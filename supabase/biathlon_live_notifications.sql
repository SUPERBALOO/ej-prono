-- Après biathlon.sql et biathlon_ibu.sql. Aucun envoi rétroactif à l'installation.
begin;

alter table public.biathlon_races add column if not exists ibu_event_id text;
alter table public.biathlon_races add column if not exists ibu_schedule_status text;
alter table public.biathlon_races add column if not exists ibu_result_status text;
alter table public.biathlon_races add column if not exists ibu_is_live boolean;

create table if not exists public.biathlon_notification_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  results_enabled boolean not null default true,
  weekend_enabled boolean not null default true
);
create table if not exists public.biathlon_completed_events (
  event_id text primary key,
  season text not null,
  name text not null,
  completed_at timestamptz not null default now()
);
create table if not exists public.biathlon_push_outbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null,
  kind text not null check(kind in ('race','weekend')),
  reference text not null,
  payload jsonb not null,
  status text not null default 'pending' check(status in ('pending','sending','sent','skipped','failed')),
  attempts integer not null default 0,
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_until timestamptz,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  last_error text,
  unique(user_id,endpoint,kind,reference)
);
create index if not exists biathlon_push_outbox_pending_idx on public.biathlon_push_outbox(status,available_at);
alter table public.biathlon_notification_preferences enable row level security;
alter table public.biathlon_completed_events enable row level security;
alter table public.biathlon_push_outbox enable row level security;
revoke all on public.biathlon_notification_preferences,public.biathlon_completed_events,public.biathlon_push_outbox from public,anon,authenticated;
grant all on public.biathlon_notification_preferences,public.biathlon_completed_events,public.biathlon_push_outbox to service_role;

create or replace function public.biathlon_queue_race_result()
returns trigger language plpgsql set search_path=public as $$
begin
  if new.status<>'official' then return new; end if;
  insert into biathlon_push_outbox(user_id,endpoint,kind,reference,payload)
    select p.user_id,s.endpoint,'race',new.id,jsonb_build_object(
      'title','EJ Prono · Résultat biathlon',
      'body',new.name || ' terminé : tu marques ' || sum(
        case when e.result_rank between 1 and 3 then e.odds * case when e.result_rank=pick.position then 2 else 1 end else 0 end
      )::text || ' points. Découvre ton classement !',
      'url','/biathlon?view=ranking&season='||new.season,
      'tag','biathlon-race-'||new.id
    )
    from biathlon_predictions p
    cross join lateral unnest(p.picks) with ordinality pick(competitor_id,position)
    join biathlon_entries e on e.race_id=new.id and e.competitor_id=pick.competitor_id
    join push_subscriptions s on s.user_id=p.user_id and s.enabled=true
    left join biathlon_notification_preferences pref on pref.user_id=p.user_id
    where p.race_id=new.id and coalesce(pref.results_enabled,true)
      and (old.status<>'official' or exists(select 1 from biathlon_push_outbox q
        where q.user_id=p.user_id and q.endpoint=s.endpoint and q.kind='race' and q.reference=new.id and q.status='pending'))
    group by p.user_id,s.endpoint
    on conflict(user_id,endpoint,kind,reference) do update set payload=excluded.payload
      where biathlon_push_outbox.status='pending';
  return new;
end;
$$;
drop trigger if exists biathlon_official_notification on public.biathlon_races;
create trigger biathlon_official_notification after update of status on public.biathlon_races
  for each row execute function public.biathlon_queue_race_result();

create or replace function public.biathlon_update_ibu_status(p_race_id text,p_event_id text,p_schedule text,p_result text,p_live boolean)
returns void language sql set search_path=public as $$
  update biathlon_races set ibu_event_id=p_event_id,ibu_schedule_status=p_schedule,
    ibu_result_status=p_result,ibu_is_live=p_live where id=p_race_id;
$$;

create or replace function public.biathlon_complete_event(p_event_id text,p_name text,p_season text,p_last_start timestamptz)
returns boolean language plpgsql set search_path=public as $$
begin
  -- L'appelant vérifie aussi que toutes les courses du calendrier IBU sont terminées ou annulées.
  if p_last_start>clock_timestamp() or not exists(
      select 1 from biathlon_races where ibu_event_id=p_event_id and status='official')
    or exists(select 1 from biathlon_races where ibu_event_id=p_event_id and status not in ('official','cancelled')
      and exists(select 1 from biathlon_predictions p where p.race_id=biathlon_races.id)) then return false; end if;
  insert into biathlon_completed_events(event_id,season,name) values(p_event_id,p_season,p_name) on conflict do nothing;
  if not found then return false; end if;
  insert into biathlon_push_outbox(user_id,endpoint,kind,reference,payload)
    select ranks.user_id,s.endpoint,'weekend',p_event_id,jsonb_build_object(
      'title','EJ Prono · Bilan de '||p_name,
      'body','Étape terminée : tu es '||ranks.rank::text||case when ranks.rank=1 then 'er' else 'e' end||
        ' au général avec '||ranks.points::text||' points. Consulte ton classement !',
      'url','/biathlon?view=ranking&season='||p_season,'tag','biathlon-weekend-'||p_event_id
    )
    from biathlon_ranking(p_season) ranks
    join push_subscriptions s on s.user_id=ranks.user_id and s.enabled=true
    left join biathlon_notification_preferences pref on pref.user_id=ranks.user_id
    where coalesce(pref.weekend_enabled,true) and exists(
      select 1 from biathlon_predictions p join biathlon_races r on r.id=p.race_id
      where p.user_id=ranks.user_id and r.ibu_event_id=p_event_id)
    on conflict(user_id,endpoint,kind,reference) do nothing;
  return true;
end;
$$;

create or replace function public.biathlon_claim_push(p_token uuid)
returns setof public.biathlon_push_outbox language sql set search_path=public as $$
  update biathlon_push_outbox q set status='sending',lease_token=p_token,
    lease_until=clock_timestamp()+interval '2 minutes',attempts=attempts+1
  where q.id in (
    select id from biathlon_push_outbox where attempts<5 and created_at>clock_timestamp()-interval '2 days'
      and ((status='pending' and available_at<=clock_timestamp()) or (status='sending' and lease_until<clock_timestamp()))
    order by created_at,kind,id for update skip locked limit 20
  ) returning q.*;
$$;

create or replace function public.biathlon_participation(p_season text)
returns jsonb language sql stable set search_path=public as $$
  select jsonb_build_object(
    'total',(select count(distinct p.user_id) from biathlon_predictions p join biathlon_races r on r.id=p.race_id
      where r.season=p_season and r.status<>'draft'),
    'races',coalesce((select jsonb_object_agg(race_id,participants) from (
      select p.race_id,count(*) participants from biathlon_predictions p join biathlon_races r on r.id=p.race_id
      where r.season=p_season group by p.race_id
    ) counts),'{}'::jsonb)
  );
$$;

create or replace function public.biathlon_prediction_stats(p_race_id text)
returns jsonb language plpgsql stable set search_path=public as $$
declare r biathlon_races; v_count bigint; v_rows jsonb;
begin
  select * into r from biathlon_races where id=p_race_id;
  if not found or r.status='draft' then raise exception 'Course introuvable.'; end if;
  select count(*) into v_count from biathlon_predictions where race_id=r.id;
  if least(r.starts_at,coalesce(r.prediction_deadline,r.starts_at))>now() then
    return jsonb_build_object('participants',v_count,'visible',false,'choices','[]'::jsonb);
  end if;
  select coalesce(jsonb_agg(to_jsonb(counts) order by counts.total desc,counts.name),'[]'::jsonb) into v_rows from (
    select e.competitor_id,e.name,count(*) filter(where pick.position=1) as "first",
      count(*) filter(where pick.position=2) as "second",count(*) filter(where pick.position=3) as "third",count(*) total
    from biathlon_predictions p cross join lateral unnest(p.picks) with ordinality pick(competitor_id,position)
    join biathlon_entries e on e.race_id=r.id and e.competitor_id=pick.competitor_id
    where p.race_id=r.id group by e.competitor_id,e.name
  ) counts;
  return jsonb_build_object('participants',v_count,'visible',true,'choices',v_rows);
end;
$$;

revoke all on function public.biathlon_queue_race_result(),public.biathlon_update_ibu_status(text,text,text,text,boolean),
  public.biathlon_complete_event(text,text,text,timestamptz),public.biathlon_claim_push(uuid) from public,anon,authenticated;
grant execute on function public.biathlon_queue_race_result(),public.biathlon_update_ibu_status(text,text,text,text,boolean),
  public.biathlon_complete_event(text,text,text,timestamptz),public.biathlon_claim_push(uuid) to service_role;
revoke all on function public.biathlon_participation(text),public.biathlon_prediction_stats(text) from public,anon,authenticated;
grant execute on function public.biathlon_participation(text),public.biathlon_prediction_stats(text) to service_role;

commit;
