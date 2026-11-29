-- À exécuter dans l'éditeur SQL Supabase avant d'activer /biathlon.
-- Courses communes à tous les joueurs, séparées des concours de football.
begin;

create table if not exists public.biathlon_races (
  id text primary key,
  name text not null check (length(name) between 1 and 200),
  season text not null check (season ~ '^20[0-9]{2}-20[0-9]{2}$'),
  discipline text not null check (discipline in ('sprint','pursuit','individual','mass_start','relay','mixed_relay','single_mixed_relay')),
  category text not null check (category in ('men','women','mixed')),
  starts_at timestamptz not null,
  status text not null default 'draft' check (status in ('draft','open','official','cancelled')),
  ranking_season text not null,
  opened_at timestamptz,
  created_at timestamptz not null default now(),
  check ((category = 'mixed') = (discipline in ('mixed_relay','single_mixed_relay')))
);

create table if not exists public.biathlon_entries (
  race_id text not null references public.biathlon_races(id) on delete cascade,
  competitor_id text not null,
  name text not null,
  nation text not null default '',
  specialty_rank integer check (specialty_rank > 0),
  odds integer check (odds > 0),
  result_rank integer check (result_rank > 0),
  primary key (race_id, competitor_id)
);

create table if not exists public.biathlon_predictions (
  race_id text not null references public.biathlon_races(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  picks text[] not null check (cardinality(picks) = 3 and array_position(picks, null) is null
    and picks[1] <> picks[2] and picks[1] <> picks[3] and picks[2] <> picks[3]),
  updated_at timestamptz not null default now(),
  primary key (race_id, user_id)
);

create index if not exists biathlon_races_season_start_idx on public.biathlon_races(season, starts_at);
create index if not exists biathlon_predictions_user_idx on public.biathlon_predictions(user_id);

alter table public.biathlon_races enable row level security;
alter table public.biathlon_entries enable row level security;
alter table public.biathlon_predictions enable row level security;

-- Toutes les lectures et écritures passent par l'API authentifiée.
revoke all on public.biathlon_races, public.biathlon_entries, public.biathlon_predictions from anon, authenticated;
grant all on public.biathlon_races, public.biathlon_entries, public.biathlon_predictions to service_role;

create or replace function public.biathlon_odds(p_rank integer, p_discipline text)
returns integer language sql immutable set search_path = public as $$
  select case when p_discipline in ('relay','mixed_relay','single_mixed_relay') then
    case when p_rank <= 3 then 2 when p_rank <= 6 then 3 when p_rank <= 10 then 4 else 5 end
  else
    case when p_rank <= 3 then 5 when p_rank <= 10 then 6 when p_rank <= 20 then 8 when p_rank <= 40 then 10 else 12 end
  end;
$$;

-- Import atomique d'un brouillon : ni cotes envoyées par le client, ni points modifiables.
create or replace function public.biathlon_create_race(p_race jsonb)
returns text language plpgsql set search_path = public as $$
declare v_id text := p_race->>'id';
begin
  if (p_race->>'starts_at')::timestamptz <= clock_timestamp() then
    raise exception 'Le départ doit être dans le futur.';
  end if;
  if jsonb_array_length(p_race->'entries') not between 3 and 300 then
    raise exception 'Entre 3 et 300 concurrents sont requis.';
  end if;
  insert into biathlon_races(id,name,season,discipline,category,starts_at,ranking_season)
    values(v_id,p_race->>'name',p_race->>'season',p_race->>'discipline',p_race->>'category',
      (p_race->>'starts_at')::timestamptz,p_race->>'ranking_season');
  insert into biathlon_entries(race_id,competitor_id,name,nation,specialty_rank)
    select v_id,e->>'competitor_id',e->>'name',coalesce(e->>'nation',''),(e->>'specialty_rank')::integer
    from jsonb_array_elements(p_race->'entries') e;
  return v_id;
end;
$$;

create or replace function public.biathlon_open_race(p_race_id text)
returns void language plpgsql set search_path = public as $$
declare r biathlon_races;
begin
  select * into r from biathlon_races where id = p_race_id for update;
  if not found then raise exception 'Course introuvable.'; end if;
  if r.status <> 'draft' then raise exception 'Seul un brouillon peut être ouvert.'; end if;
  if r.starts_at <= clock_timestamp() then raise exception 'La course a déjà commencé.'; end if;
  if (select count(*) from biathlon_entries where race_id = r.id) < 3 then
    raise exception 'Trois concurrents minimum sont requis.';
  end if;
  if r.ranking_season <> r.season and (
    r.ranking_season <> ((left(r.season,4)::integer - 1)::text || '-' || left(r.season,4))
    or exists(select 1 from biathlon_races b where b.season=r.season and b.discipline=r.discipline
      and b.category=r.category and b.status='official' and b.starts_at < r.starts_at)
  ) then raise exception 'Utilisez le classement actuel de cette spécialité.'; end if;
  update biathlon_entries set odds = biathlon_odds(specialty_rank,r.discipline) where race_id=r.id;
  update biathlon_races set status='open', opened_at=clock_timestamp() where id=r.id;
end;
$$;

-- Le verrou partagé avec l'ouverture et les résultats supprime les courses critiques.
create or replace function public.biathlon_save_prediction(p_race_id text, p_user_id uuid, p_picks text[])
returns void language plpgsql set search_path = public as $$
declare r biathlon_races;
begin
  select * into r from biathlon_races where id=p_race_id for update;
  if not found then raise exception 'Course introuvable.'; end if;
  if r.status <> 'open' or r.starts_at <= clock_timestamp() then
    raise exception 'Les pronostics sont fermés pour cette course.';
  end if;
  if cardinality(p_picks) <> 3 or (select count(distinct x) from unnest(p_picks) x) <> 3 then
    raise exception 'Choisissez trois concurrents distincts dans l’ordre.';
  end if;
  if (select count(*) from biathlon_entries where race_id=r.id and competitor_id=any(p_picks) and odds is not null) <> 3 then
    raise exception 'Un concurrent est absent de cette course.';
  end if;
  insert into biathlon_predictions(race_id,user_id,picks) values(r.id,p_user_id,p_picks)
    on conflict(race_id,user_id) do update set picks=excluded.picks,updated_at=clock_timestamp();
end;
$$;

-- Résultats complets : null = non partant, abandon, disqualification ou non classé.
-- Une correction remplace l'arrivée entière dans une transaction ; les classements suivent immédiatement.
create or replace function public.biathlon_settle_race(p_race_id text, p_results jsonb)
returns void language plpgsql set search_path = public as $$
declare r biathlon_races;
begin
  select * into r from biathlon_races where id=p_race_id for update;
  if not found then raise exception 'Course introuvable.'; end if;
  if r.status not in ('open','official') or r.starts_at > clock_timestamp() then
    raise exception 'La course ne peut pas encore recevoir de résultat officiel.';
  end if;
  if jsonb_typeof(p_results) <> 'array' then raise exception 'Résultats invalides.'; end if;
  if jsonb_array_length(p_results) <> (select count(*) from biathlon_entries where race_id=r.id)
    or (select count(distinct e->>'competitor_id') from jsonb_array_elements(p_results) e) <> jsonb_array_length(p_results)
    or exists(select 1 from jsonb_array_elements(p_results) e where not exists(
      select 1 from biathlon_entries b where b.race_id=r.id and b.competitor_id=e->>'competitor_id')) then
    raise exception 'Fournissez une fois chaque concurrent de la liste de départ.';
  end if;
  if exists(select 1 from jsonb_array_elements(p_results) e where e->>'rank' is not null and
    (e->>'rank' !~ '^[1-9][0-9]*$')) then raise exception 'Les rangs doivent être des entiers positifs ou null.'; end if;
  if exists(select 1 from generate_series(1,3) position where not exists(
    select 1 from jsonb_array_elements(p_results) e where (e->>'rank')::integer=position)
    and (select count(*) from jsonb_array_elements(p_results) e where (e->>'rank')::integer < position) < position) then
    raise exception 'Le podium officiel doit contenir les places 1, 2 et 3 (ex æquo acceptés).';
  end if;
  update biathlon_entries b set result_rank=(e->>'rank')::integer
    from jsonb_array_elements(p_results) e where b.race_id=r.id and b.competitor_id=e->>'competitor_id';
  update biathlon_races set status='official' where id=r.id;
end;
$$;

create or replace function public.biathlon_cancel_race(p_race_id text)
returns void language plpgsql set search_path = public as $$
begin
  perform 1 from biathlon_races where id=p_race_id for update;
  if not found then raise exception 'Course introuvable.'; end if;
  update biathlon_races set status='cancelled' where id=p_race_id;
end;
$$;

create or replace function public.biathlon_ranking(p_season text, p_discipline text default null, p_category text default null)
returns table(user_id uuid,pseudo text,points bigint,exact_positions bigint,podium_hits bigint,races bigint,rank bigint)
language sql stable set search_path = public as $$
  with totals as (
    select p.user_id,
      sum(case when r.status='official' and e.result_rank between 1 and 3
        then e.odds * case when e.result_rank=pick.position then 2 else 1 end else 0 end)::bigint points,
      count(*) filter(where r.status='official' and e.result_rank=pick.position and e.result_rank between 1 and 3) exact_positions,
      count(*) filter(where r.status='official' and e.result_rank between 1 and 3) podium_hits,
      count(distinct r.id) filter(where r.status='official') races
    from biathlon_predictions p join biathlon_races r on r.id=p.race_id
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

-- Pas d'appel RPC direct avec un user_id arbitraire, même depuis une session connectée.
revoke all on function public.biathlon_odds(integer,text), public.biathlon_create_race(jsonb),
  public.biathlon_open_race(text), public.biathlon_save_prediction(text,uuid,text[]),
  public.biathlon_settle_race(text,jsonb), public.biathlon_cancel_race(text),
  public.biathlon_ranking(text,text,text) from public, anon, authenticated;
grant execute on function public.biathlon_odds(integer,text), public.biathlon_create_race(jsonb),
  public.biathlon_open_race(text), public.biathlon_save_prediction(text,uuid,text[]),
  public.biathlon_settle_race(text,jsonb), public.biathlon_cancel_race(text),
  public.biathlon_ranking(text,text,text) to service_role;

commit;
