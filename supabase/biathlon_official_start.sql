-- Démarrage officiel à Hochfilzen, le vendredi 4 décembre 2026 (heure de Paris).
-- À exécuter après biathlon.sql. Effet immédiat, sans suppression de pronostics.
begin;

create table if not exists public.biathlon_scoring_periods (
  season text primary key,
  starts_at timestamptz not null
);
alter table public.biathlon_scoring_periods enable row level security;
revoke all on public.biathlon_scoring_periods from public,anon,authenticated;
grant all on public.biathlon_scoring_periods to service_role;

insert into public.biathlon_scoring_periods(season,starts_at)
values('2026-2027','2026-12-04T00:00:00+01:00')
on conflict(season) do update set starts_at=excluded.starts_at;

create or replace function public.biathlon_ranking(p_season text,p_discipline text default null,p_category text default null)
returns table(user_id uuid,pseudo text,points bigint,exact_positions bigint,podium_hits bigint,races bigint,rank bigint)
language sql stable set search_path=public as $$
  with scoring_period as (
    select coalesce((select s.starts_at from biathlon_scoring_periods s where s.season=p_season),'-infinity'::timestamptz) starts_at
  ), totals as (
    select p.user_id,
      sum(case when r.status='official' and r.starts_at>=period.starts_at and e.result_rank between 1 and 3
        then e.odds * case when e.result_rank=pick.position then 2 else 1 end else 0 end)::bigint points,
      count(*) filter(where r.status='official' and r.starts_at>=period.starts_at
        and e.result_rank=pick.position and e.result_rank between 1 and 3) exact_positions,
      count(*) filter(where r.status='official' and r.starts_at>=period.starts_at
        and e.result_rank between 1 and 3) podium_hits,
      count(distinct r.id) filter(where r.status='official' and r.starts_at>=period.starts_at) races
    from biathlon_predictions p join biathlon_races r on r.id=p.race_id
    cross join scoring_period period
    cross join lateral unnest(p.picks) with ordinality pick(competitor_id,position)
    join biathlon_entries e on e.race_id=r.id and e.competitor_id=pick.competitor_id
    where r.season=p_season and (p_discipline is null or r.discipline=p_discipline)
      and (p_category is null or r.category=p_category)
    group by p.user_id
  )
  select t.user_id,coalesce(pr.pseudo,'Joueur')::text,t.points,t.exact_positions,t.podium_hits,t.races,
    rank() over(order by t.points desc)
  from totals t left join profiles pr on pr.id=t.user_id
  order by t.points desc,coalesce(pr.pseudo,'Joueur'),t.user_id;
$$;

revoke all on function public.biathlon_ranking(text,text,text) from public,anon,authenticated;
grant execute on function public.biathlon_ranking(text,text,text) to service_role;

-- Une éventuelle notification encore en attente pour une course test est neutralisée.
do $$
begin
  if to_regclass('public.biathlon_push_outbox') is not null then
    update public.biathlon_push_outbox q set status='skipped',lease_token=null,lease_until=null,
      last_error='Course de test avant le démarrage officiel'
    where q.kind='race' and q.status='pending' and exists(
      select 1 from public.biathlon_races r join public.biathlon_scoring_periods s on s.season=r.season
      where r.id=q.reference and r.season='2026-2027' and r.starts_at<s.starts_at
    );
    if to_regclass('public.biathlon_completed_events') is not null then
      update public.biathlon_push_outbox q set status='skipped',lease_token=null,lease_until=null,
        last_error='Étape de test avant le démarrage officiel'
      where q.kind='weekend' and q.status='pending' and exists(
        select 1 from public.biathlon_completed_events e where e.event_id=q.reference and e.season='2026-2027'
      ) and not exists(
        select 1 from public.biathlon_races r join public.biathlon_scoring_periods s on s.season=r.season
        where r.ibu_event_id=q.reference and r.starts_at>=s.starts_at
      );
    end if;
  end if;
end;
$$;

commit;

-- Vérification : les anciens participants restent présents, tous à zéro avant Hochfilzen.
select pseudo,points,exact_positions,podium_hits,races,rank from public.biathlon_ranking('2026-2027');

-- Réversible : supprimer seulement la configuration ci-dessous réintègre les points de test.
-- delete from public.biathlon_scoring_periods where season='2026-2027';
