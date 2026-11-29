import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { previousSeason, seasonAt, type Category, type Discipline, type RaceInput } from "@/lib/biathlon";
import { IbuClient, IbuError, ibuRaceInput, ibuSeason, ibuSpecialty, isIbuOfficial, mixedSpecialtyRanks, normalizeIbuRows, specialtyRanks,
  type IbuCompetition, type IbuCup, type IbuEvent, type IbuResults, type IbuStandings, type NormalizedResult } from "@/lib/ibu";

export const IBU_HEALTH_COLUMNS = "status,last_attempt,last_success,last_error,consecutive_failures,retry_at,lease_until,summary";
export type IbuHealth = {
  status: "never" | "running" | "ok" | "error";
  last_attempt: string | null; last_success: string | null; last_error: string | null;
  consecutive_failures: number; retry_at: string | null; lease_until: string | null;
  summary: { opened?: number; settled?: number; draft?: number; checked?: number; warnings?: string[] };
};

function array<T>(value: unknown, label: string): T[] {
  if (!Array.isArray(value)) throw new IbuError(`Format IBU inattendu : ${label}.`);
  return value as T[];
}

export async function syncIbu(db: SupabaseClient, season = seasonAt(), fetcher?: typeof fetch) {
  ibuSeason(season);
  const token = randomUUID();
  const claim = await db.rpc("biathlon_ibu_claim", { p_token: token });
  if (claim.error) throw claim.error;
  if (!claim.data) return { skipped: true, reason: "Une synchronisation est déjà en cours, trop récente ou temporairement en pause." };
  const startedAt = Date.now();
  const summary = { opened: 0, settled: 0, draft: 0, checked: 0, warnings: [] as string[] };
  const state = await db.from("biathlon_ibu_state").select("public_key").eq("id", true).single();
  const client = new IbuClient({
    fetcher,
    key: process.env.IBU_API_KEY || state.data?.public_key,
    onKey: async (key) => {
      const { error } = await db.from("biathlon_ibu_state").update({ public_key: key }).eq("id", true).eq("run_token", token);
      if (error) throw error;
    },
  });
  const memo = new Map<string, Promise<unknown>>();
  const calendars = new Map<string, Promise<{ event: IbuEvent; competition: IbuCompetition }[]>>();
  const rankings = new Map<string, Promise<{ ranks: Map<string, number>; season: string }>>();

  async function load<T>(endpoint: "Events" | "Competitions" | "Cups" | "CupResults" | "Results", params: Record<string, string>, ttl: number): Promise<T> {
    const key = `${endpoint}:${JSON.stringify(params)}`;
    const existing = memo.get(key);
    if (existing) return existing as Promise<T>;
    const promise = (async () => {
      const cached = await db.from("biathlon_ibu_cache").select("payload,fetched_at").eq("key", key).maybeSingle();
      if (cached.error) throw cached.error;
      const cachedFinal = endpoint !== "Results" || ttl <= 120_000 ||
        (cached.data?.payload?.IsResult === true && cached.data?.payload?.Competition?.StatusId === 11);
      if (cached.data && cachedFinal && Date.parse(cached.data.fetched_at) > Date.now() - ttl) return cached.data.payload as T;
      if (Date.now() - startedAt > 210_000) throw new IbuError("Synchronisation longue : les imports déjà validés sont conservés. La prochaine exécution poursuivra le travail.");
      const value = await client.get<T>(endpoint, params);
      const stored = await db.from("biathlon_ibu_cache").upsert({ key, payload: value, fetched_at: new Date().toISOString() });
      if (stored.error) throw stored.error;
      return value;
    })();
    memo.set(key, promise);
    return promise;
  }

  function calendar(selectedSeason: string) {
    const existing = calendars.get(selectedSeason);
    if (existing) return existing;
    const promise = (async () => {
      const events = array<IbuEvent>(await load("Events", { SeasonId: ibuSeason(selectedSeason), Level: "1" }, 6 * 3600_000), "étapes");
      const result: { event: IbuEvent; competition: IbuCompetition }[] = [];
      for (const event of events) {
        const active = Date.parse(event.StartDate) < Date.now() + 7 * 86400_000 && Date.parse(event.EndDate) > Date.now() - 3 * 86400_000;
        const competitions = array<IbuCompetition>(await load("Competitions", { EventId: event.EventId }, active ? 120_000 : 86400_000), "courses");
        for (const competition of competitions) {
          if (typeof competition.RaceId !== "string" || !Number.isFinite(Date.parse(competition.StartTime))) throw new IbuError("Identifiant ou horaire de course IBU invalide.");
          if (ibuSpecialty(competition)) result.push({ event, competition });
        }
      }
      return result.sort((a, b) => Date.parse(a.competition.StartTime) - Date.parse(b.competition.StartTime));
    })();
    calendars.set(selectedSeason, promise);
    return promise;
  }

  async function results(competition: IbuCompetition) {
    const historical = Date.parse(competition.StartTime) < Date.now() - 3 * 86400_000 && competition.ResultStatus === "OFFICIAL";
    const data = await load<IbuResults>("Results", { RaceId: competition.RaceId }, historical ? 7 * 86400_000 : 120_000);
    if (data.RaceId !== competition.RaceId || data.Competition?.RaceId !== competition.RaceId ||
      data.Competition?.catId !== competition.catId || data.Competition?.DisciplineId !== competition.DisciplineId ||
      !Array.isArray(data.Results) || typeof data.IsResult !== "boolean" || typeof data.IsStartList !== "boolean") throw new IbuError("Résultats IBU incompatibles avec la course.");
    return data;
  }

  function rankFor(specialty: { discipline: Discipline; category: Category }) {
    const key = `${specialty.discipline}:${specialty.category}`;
    const existing = rankings.get(key);
    if (existing) return existing;
    const promise = (async () => {
      for (const selectedSeason of [season, previousSeason(season)]) {
        if (specialty.discipline === "mixed_relay" || specialty.discipline === "single_mixed_relay") {
          const races: { discipline: Discipline; results: NormalizedResult[] }[] = [];
          for (const { competition } of await calendar(selectedSeason)) {
            if (!competition.RaceId.includes("SWRLCP") || ibuSpecialty(competition)?.discipline !== specialty.discipline || competition.ResultStatus !== "OFFICIAL") continue;
            const data = await results(competition);
            if (isIbuOfficial(competition, data)) races.push({ discipline: specialty.discipline, results: normalizeIbuRows(data.Results, specialty.discipline) });
          }
          if (races.length) {
            const ranks = mixedSpecialtyRanks(races, specialty.discipline);
            if (!ranks.size) throw new IbuError("Points IBU manquants pour calculer le classement du relais mixte concerné.");
            return { ranks, season: selectedSeason };
          }
          if (selectedSeason !== season) return { ranks: new Map<string, number>(), season: selectedSeason };
        } else {
          const catId = specialty.category === "men" ? "SM" : "SW";
          const disciplineId = ({ sprint: "SP", pursuit: "PU", individual: "IN", mass_start: "MS", relay: "RL" } as Record<string, string>)[specialty.discipline];
          const cups = array<IbuCup>(await load("Cups", { SeasonId: ibuSeason(selectedSeason) }, 6 * 3600_000), "coupes");
          const matches = cups.filter((cup) => cup.Level === 1 && cup.CatId === catId && cup.DisciplineId === disciplineId);
          if (matches.length !== 1) throw new IbuError(`Classement IBU introuvable ou ambigu : ${key}.`);
          const data = await load<IbuStandings>("CupResults", { CupId: matches[0].CupId }, selectedSeason === season ? 120_000 : 7 * 86400_000);
          if (!Array.isArray(data.Rows)) throw new IbuError("Classement IBU illisible.");
          const ranks = specialtyRanks(matches[0], data, specialty);
          if (ranks.size || selectedSeason !== season) return { ranks, season: selectedSeason };
          // Si une course a déjà été officiellement jugée, un classement vide est une anomalie,
          // pas une raison d'attribuer silencieusement les cotes de l'an dernier.
          if ((await calendar(season)).some(({ competition }) => {
            const type = ibuSpecialty(competition);
            return competition.RaceId.includes("SWRLCP") && competition.ResultStatus === "OFFICIAL" && type?.discipline === specialty.discipline && type.category === specialty.category;
          })) throw new IbuError(`Le classement actuel ${key} est vide malgré un résultat officiel. Ouverture suspendue.`);
        }
      }
      throw new IbuError("Classement IBU indisponible.");
    })();
    rankings.set(key, promise);
    return promise;
  }

  try {
    if (state.error) throw state.error;
    const local = await db.from("biathlon_races").select("ibu_race_id,status,ranking_season,starts_at").eq("season", season).not("ibu_race_id", "is", null);
    if (local.error) throw local.error;
    const imported = new Map((local.data ?? []).map((race) => [race.ibu_race_id as string, race]));
    const seasonCalendar = await calendar(season);
    for (const { event, competition } of seasonCalendar) {
      const specialty = ibuSpecialty(competition)!;
      const known = imported.get(competition.RaceId);
      const past = Date.parse(competition.StartTime) <= Date.now();
      if (past && !known) continue;
      const cancelled = [competition.ScheduleStatus, competition.ResultStatus].some((status) => status === "CANCELLED" || status === "CANCELED");
      let input: RaceInput = ibuRaceInput(competition, event, season, [], new Map(), known?.ranking_season ?? season);
      let official: NormalizedResult[] | null = null;
      // Les listes ne sont demandées qu'à l'approche du départ ; les autres courses restent en brouillon.
      if (!cancelled && (known?.status === "open" || known?.status === "official" || Date.parse(competition.StartTime) < Date.now() + 2 * 86400_000)) {
        const data = await results(competition);
        if (!past && (!known || known.status === "draft") && data.IsStartList && data.Results.length) {
          const ranking = await rankFor(specialty);
          input = ibuRaceInput(competition, event, season, normalizeIbuRows(data.Results, specialty.discipline), ranking.ranks, ranking.season);
        }
        if (known && isIbuOfficial(competition, data)) official = normalizeIbuRows(data.Results, specialty.discipline);
      }
      const hash = official ? createHash("sha256").update(JSON.stringify([...official].sort((a, b) => a.competitor_id.localeCompare(b.competitor_id)))).digest("hex") : null;
      const saved = await db.rpc("biathlon_ibu_import", {
        p_race: input, p_external_id: competition.RaceId, p_results: official, p_hash: hash, p_cancelled: cancelled, p_token: token,
      });
      if (saved.error) throw saved.error;
      const tracked = await db.rpc("biathlon_update_ibu_status", {
        p_race_id: input.id, p_event_id: event.EventId,
        p_schedule: competition.ScheduleStatus, p_result: competition.ResultStatus,
        p_live: competition.IsLive ?? null,
      });
      if (tracked.error) throw tracked.error;
      summary.checked++;
      if (saved.data === "opened") summary.opened++;
      if (saved.data === "settled") summary.settled++;
      if (saved.data === "draft") summary.draft++;
    }
    const stages = new Map<string, typeof seasonCalendar>();
    for (const item of seasonCalendar) stages.set(item.event.EventId, [...(stages.get(item.event.EventId) ?? []), item]);
    for (const [eventId, races] of stages) {
      const lastStart = Math.max(...races.map(({ competition }) => Date.parse(competition.StartTime)));
      if (lastStart > Date.now() || lastStart < Date.now() - 2 * 86400_000) continue;
      const finished = races.every(({ competition }) =>
        [competition.ScheduleStatus, competition.ResultStatus].some((status) => status === "CANCELLED" || status === "CANCELED") ||
        (competition.ScheduleStatus === "FINISHED" && competition.ResultStatus === "OFFICIAL"));
      if (!finished) continue;
      const completed = await db.rpc("biathlon_complete_event", { p_event_id: eventId, p_name: races[0].event.ShortDescription, p_season: season, p_last_start: new Date(lastStart).toISOString() });
      if (completed.error) throw completed.error;
    }
    const done = await db.from("biathlon_ibu_state").update({
      status: "ok", last_success: new Date().toISOString(), last_error: null, consecutive_failures: 0,
      retry_at: null, lease_until: null, run_token: null, summary,
    }).eq("id", true).eq("run_token", token);
    if (done.error) throw done.error;
    return { skipped: false, ...summary, keyRefreshed: client.keyRefreshed };
  } catch (error) {
    const message = error instanceof IbuError ? error.message : "Échec de l’import IBU ou de son enregistrement. Les données existantes sont conservées.";
    const failures = await db.from("biathlon_ibu_state").select("consecutive_failures").eq("id", true).single();
    const recorded = await db.from("biathlon_ibu_state").update({
      status: "error", last_error: message, consecutive_failures: (failures.data?.consecutive_failures ?? 0) + 1,
      retry_at: new Date(Date.now() + (error instanceof IbuError ? error.retryAfter : 300) * 1000).toISOString(),
      lease_until: null, run_token: null, summary,
    }).eq("id", true).eq("run_token", token);
    if (recorded.error) console.error("Impossible d’enregistrer l’état IBU", recorded.error.code);
    console.error("Synchronisation IBU :", message);
    if (!(error instanceof IbuError)) throw error;
    throw new IbuError(message, error.status === 429 ? 429 : 502, error.retryAfter);
  }
}
