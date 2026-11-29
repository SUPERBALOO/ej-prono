-- Après supabase/biathlon.sql. Import IBU, suivi de santé et verrou inter-instances.
begin;

alter table public.biathlon_races add column if not exists ibu_race_id text;
alter table public.biathlon_races add column if not exists ibu_checked_at timestamptz;
alter table public.biathlon_races add column if not exists ibu_result_hash text;
alter table public.biathlon_races add column if not exists prediction_deadline timestamptz;
create unique index if not exists biathlon_races_ibu_id_idx on public.biathlon_races(ibu_race_id) where ibu_race_id is not null;

create table if not exists public.biathlon_ibu_state (
  id boolean primary key default true check(id),
  public_key text,
  status text not null default 'never' check(status in ('never','running','ok','error')),
  last_attempt timestamptz,
  last_success timestamptz,
  last_error text,
  consecutive_failures integer not null default 0,
  retry_at timestamptz,
  run_token uuid,
  lease_until timestamptz,
  summary jsonb not null default '{}'::jsonb
);
insert into public.biathlon_ibu_state(id) values(true) on conflict do nothing;

create table if not exists public.biathlon_ibu_cache (
  key text primary key,
  payload jsonb not null,
  fetched_at timestamptz not null default now()
);
alter table public.biathlon_ibu_state enable row level security;
alter table public.biathlon_ibu_cache enable row level security;
revoke all on public.biathlon_ibu_state,public.biathlon_ibu_cache from public,anon,authenticated;
grant all on public.biathlon_ibu_state,public.biathlon_ibu_cache to service_role;

create or replace function public.biathlon_ibu_claim(p_token uuid)
returns boolean language plpgsql set search_path=public as $$
begin
  update biathlon_ibu_state set run_token=p_token,lease_until=clock_timestamp()+interval '6 minutes',
    status='running',last_attempt=clock_timestamp()
  where id=true and (lease_until is null or lease_until < clock_timestamp())
    and (last_attempt is null or last_attempt < clock_timestamp()-interval '4 minutes')
    and (retry_at is null or retry_at <= clock_timestamp());
  return found;
end;
$$;

create or replace function public.biathlon_ibu_import(
  p_race jsonb, p_external_id text, p_results jsonb, p_hash text, p_cancelled boolean, p_token uuid
) returns text language plpgsql set search_path=public as $$
declare r biathlon_races; v_count integer; v_settlement jsonb; v_start timestamptz;
begin
  perform 1 from biathlon_ibu_state where id=true and run_token=p_token and lease_until > clock_timestamp() for share;
  if not found then raise exception 'Verrou IBU expiré.'; end if;
  if p_external_id !~ '^BT[0-9]{4}[A-Z0-9_]+$' or p_race->>'id' <> 'ibu:'||p_external_id then
    raise exception 'Identifiant IBU invalide.';
  end if;
  v_start := (p_race->>'starts_at')::timestamptz;
  select * into r from biathlon_races where ibu_race_id=p_external_id for update;
  if not found then
    -- Aucune course rétroactive : on n'ouvre jamais un pronostic après son départ.
    if v_start <= clock_timestamp() or p_cancelled then return 'ignored'; end if;
    insert into biathlon_races(id,ibu_race_id,name,season,discipline,category,starts_at,ranking_season)
      values(p_race->>'id',p_external_id,p_race->>'name',p_race->>'season',p_race->>'discipline',
        p_race->>'category',v_start,p_race->>'ranking_season') returning * into r;
  end if;
  if r.season <> p_race->>'season' or r.discipline <> p_race->>'discipline' or r.category <> p_race->>'category' then
    raise exception 'La spécialité IBU a changé : vérification manuelle requise.';
  end if;
  if r.status='cancelled' then return 'cancelled'; end if;
  if p_cancelled then
    perform biathlon_cancel_race(r.id);
    update biathlon_races set ibu_checked_at=clock_timestamp() where id=r.id;
    return 'cancelled';
  end if;
  -- Une modification d'horaire ne réouvre jamais une fenêtre déjà fermée.
  update biathlon_races set starts_at=v_start,name=p_race->>'name',ibu_checked_at=clock_timestamp(),
    prediction_deadline=case when status in ('open','official') then least(coalesce(prediction_deadline,r.starts_at),v_start) else null end
    where id=r.id;
  if r.status='draft' and v_start > clock_timestamp() then
    v_count:=jsonb_array_length(p_race->'entries');
    if v_count>=3 then
      if v_count>300 then raise exception 'Trop de concurrents IBU.'; end if;
      delete from biathlon_entries where race_id=r.id;
      insert into biathlon_entries(race_id,competitor_id,name,nation,specialty_rank)
        select r.id,e->>'competitor_id',e->>'name',e->>'nation',(e->>'specialty_rank')::integer
        from jsonb_array_elements(p_race->'entries') e;
      update biathlon_races set ranking_season=p_race->>'ranking_season' where id=r.id;
      perform biathlon_open_race(r.id);
      update biathlon_races set prediction_deadline=v_start where id=r.id;
      return 'opened';
    end if;
    return 'draft';
  end if;
  if r.status='draft' then return 'ignored'; end if;
  if p_results is not null and (r.status <> 'official' or r.ibu_result_hash is distinct from p_hash) then
    if v_start > clock_timestamp() then raise exception 'Résultat IBU reçu avant le départ.'; end if;
    if jsonb_typeof(p_results)<>'array' or jsonb_array_length(p_results)<3 then raise exception 'Résultats IBU incomplets.'; end if;
    if (select count(distinct e->>'competitor_id') from jsonb_array_elements(p_results) e) <> jsonb_array_length(p_results) then
      raise exception 'Concurrents IBU en double.';
    end if;
    -- Les concurrents ajoutés après ouverture ne modifient aucun pronostic ni aucune cote existante.
    insert into biathlon_entries(race_id,competitor_id,name,nation,odds)
      select r.id,e->>'competitor_id',e->>'name',e->>'nation',biathlon_odds(null,r.discipline)
      from jsonb_array_elements(p_results) e on conflict(race_id,competitor_id) do nothing;
    select jsonb_agg(jsonb_build_object('competitor_id',b.competitor_id,'rank',e->'rank')) into v_settlement
      from biathlon_entries b left join jsonb_array_elements(p_results) e on e->>'competitor_id'=b.competitor_id
      where b.race_id=r.id;
    perform biathlon_settle_race(r.id,v_settlement);
    update biathlon_races set ibu_result_hash=p_hash where id=r.id;
    return 'settled';
  end if;
  return 'unchanged';
end;
$$;

-- Échéance indépendante de l'horaire affiché, y compris en cas de report.
create or replace function public.biathlon_save_prediction(p_race_id text,p_user_id uuid,p_picks text[])
returns void language plpgsql set search_path=public as $$
declare r biathlon_races;
begin
  select * into r from biathlon_races where id=p_race_id for update;
  if not found then raise exception 'Course introuvable.'; end if;
  if r.status<>'open' or least(r.starts_at,coalesce(r.prediction_deadline,r.starts_at))<=clock_timestamp() then
    raise exception 'Les pronostics sont fermés pour cette course.';
  end if;
  if cardinality(p_picks)<>3 or (select count(distinct x) from unnest(p_picks) x)<>3 then
    raise exception 'Choisissez trois concurrents distincts dans l’ordre.';
  end if;
  if (select count(*) from biathlon_entries where race_id=r.id and competitor_id=any(p_picks) and odds is not null)<>3 then
    raise exception 'Un concurrent est absent de cette course.';
  end if;
  insert into biathlon_predictions(race_id,user_id,picks) values(r.id,p_user_id,p_picks)
    on conflict(race_id,user_id) do update set picks=excluded.picks,updated_at=clock_timestamp();
end;
$$;

revoke all on function public.biathlon_ibu_claim(uuid),public.biathlon_ibu_import(jsonb,text,jsonb,text,boolean,uuid),
  public.biathlon_save_prediction(text,uuid,text[]) from public,anon,authenticated;
grant execute on function public.biathlon_ibu_claim(uuid),public.biathlon_ibu_import(jsonb,text,jsonb,text,boolean,uuid),
  public.biathlon_save_prediction(text,uuid,text[]) to service_role;

commit;
