import type { Category, Discipline, RaceInput } from "./biathlon";

export type IbuEvent = { EventId: string; SeasonId: string; StartDate: string; EndDate: string; ShortDescription: string };
export type IbuCompetition = {
  RaceId: string; catId: string; DisciplineId: string; StartTime: string;
  Description: string; StatusId: number; ScheduleStatus: string | null; ResultStatus: string | null;
  IsLive?: boolean; HasLiveData?: boolean;
};
export type IbuCup = { CupId: string; CatId: string; DisciplineId: string; Level: number; Status: string };
export type IbuRow = {
  IBUId: string; Nat: string; Name: string; Rank: string | null;
  IsTeam?: boolean; IRM?: string | null; WC?: string | null;
};
export type IbuResults = {
  RaceId: string; IsStartList: boolean; IsResult: boolean;
  Competition: IbuCompetition; Results: IbuRow[];
};
export type IbuStandings = { CupId: string; Rows: IbuRow[]; AsOf?: string };
export type NormalizedResult = { competitor_id: string; name: string; nation: string; rank: number | null; wc_points: number };

export class IbuError extends Error {
  status: number;
  retryAfter: number;
  constructor(message: string, status = 502, retryAfter = 300) {
    super(message); this.status = status; this.retryAfter = retryAfter;
  }
}

const SITE = "https://www.biathlonresults.com/";
const BASE = "https://biathlonresults.com/modules/sportapi/api/";

export function ibuSeason(season: string) {
  if (!/^20\d{2}-20\d{2}$/.test(season) || Number(season.slice(5)) !== Number(season.slice(0, 4)) + 1) throw new IbuError("Saison IBU invalide.");
  return season.slice(2, 4) + season.slice(7, 9);
}

export function ibuSpecialty(competition: Pick<IbuCompetition, "catId" | "DisciplineId">): { discipline: Discipline; category: Category } | null {
  const category = ({ SM: "men", SW: "women", MX: "mixed" } as const)[competition.catId as "SM" | "SW" | "MX"];
  if (!category) return null;
  if (category === "mixed") {
    if (competition.DisciplineId === "RL") return { discipline: "mixed_relay", category };
    if (competition.DisciplineId === "SR") return { discipline: "single_mixed_relay", category };
    return null;
  }
  const discipline = ({ SP: "sprint", PU: "pursuit", IN: "individual", SI: "individual", MS: "mass_start", RL: "relay" } as const)[competition.DisciplineId as "SP" | "PU" | "IN" | "SI" | "MS" | "RL"];
  return discipline ? { discipline, category } : null;
}

export function isIbuOfficial(competition: IbuCompetition, results: IbuResults) {
  // IsResult seul peut désigner un classement provisoire. On exige aussi le statut officiel du calendrier.
  return competition.ResultStatus === "OFFICIAL" && competition.ScheduleStatus === "FINISHED" &&
    results.IsResult === true && results.IsStartList === false && results.RaceId === competition.RaceId;
}

export function normalizeIbuRows(rows: IbuRow[], discipline: Discipline): NormalizedResult[] {
  const relay = discipline === "relay" || discipline === "mixed_relay" || discipline === "single_mixed_relay";
  const seen = new Set<string>();
  return rows.filter((row) => relay ? row.IsTeam === true : row.IsTeam !== true).map((row) => {
    const id = relay ? row.Nat : row.IBUId;
    if (typeof id !== "string" || !id.trim() || seen.has(id) || typeof row.Name !== "string" || !row.Name.trim() || typeof row.Nat !== "string") throw new IbuError("Liste IBU invalide ou concurrents en double.");
    seen.add(id);
    const invalid = row.IRM != null && row.IRM.trim() !== "";
    // LAP peut conserver un rang officiel pour les équipes doublées ; DNS/DNF/DSQ n'en ont pas.
    const excluded = invalid && row.IRM !== "LAP";
    const rank = !excluded && typeof row.Rank === "string" && /^[1-9]\d*$/.test(row.Rank.trim()) ? Number(row.Rank) : null;
    const points = row.WC == null || row.WC === "" ? 0 : Number(row.WC);
    if (!Number.isSafeInteger(points) || points < 0 || (rank !== null && !Number.isSafeInteger(rank))) throw new IbuError("Rang ou points IBU invalides.");
    return { competitor_id: id, name: row.Name, nation: row.Nat, rank, wc_points: excluded ? 0 : points };
  });
}

export function specialtyRanks(cup: IbuCup, standings: IbuStandings, specialty: { discipline: Discipline; category: Category }) {
  const expectedCategory = specialty.category === "men" ? "SM" : specialty.category === "women" ? "SW" : "MX";
  const expectedDiscipline = ({ sprint: "SP", pursuit: "PU", individual: "IN", mass_start: "MS", relay: "RL", mixed_relay: "RL", single_mixed_relay: "SR" } as const)[specialty.discipline];
  if (cup.Level !== 1 || cup.CatId !== expectedCategory || cup.DisciplineId !== expectedDiscipline || cup.CupId !== standings.CupId || specialty.category === "mixed") throw new IbuError("Le classement IBU ne correspond pas à la spécialité demandée.");
  const ranks = new Map<string, number>();
  for (const row of standings.Rows) {
    const id = specialty.discipline === "relay" ? row.Nat : row.IBUId;
    if (typeof id !== "string" || !id || !/^[1-9]\d*$/.test(String(row.Rank)) || ranks.has(id)) throw new IbuError("Classement IBU invalide.");
    ranks.set(id, Number(row.Rank));
  }
  return ranks;
}

export function mixedSpecialtyRanks(races: { discipline: Discipline; results: NormalizedResult[] }[], discipline: "mixed_relay" | "single_mixed_relay") {
  const scores = new Map<string, number>();
  for (const race of races) {
    if (race.discipline !== discipline) continue;
    for (const result of race.results) {
      if (result.wc_points > 0) scores.set(result.competitor_id, (scores.get(result.competitor_id) ?? 0) + result.wc_points);
    }
  }
  const ordered = [...scores].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  let rank = 0;
  return new Map(ordered.map(([id, points], index) => {
    if (index === 0 || points !== ordered[index - 1][1]) rank = index + 1;
    return [id, rank];
  }));
}

export function ibuRaceInput(competition: IbuCompetition, event: IbuEvent, season: string, rows: NormalizedResult[], ranks: Map<string, number>, rankingSeason: string): RaceInput {
  const specialty = ibuSpecialty(competition);
  if (!specialty || !Number.isFinite(Date.parse(competition.StartTime))) throw new IbuError("Course IBU non prise en charge.");
  return {
    id: `ibu:${competition.RaceId}`, season, ...specialty,
    name: `${event.ShortDescription} · ${competition.Description}`,
    starts_at: competition.StartTime, ranking_season: rankingSeason,
    entries: rows.map((row) => ({ competitor_id: row.competitor_id, name: row.name, nation: row.nation, specialty_rank: ranks.get(row.competitor_id) ?? null })),
  };
}

export function findPublicIbuKey(source: string) {
  return source.match(/(?:window\.)?ApiKey\s*=\s*["']([0-9a-fA-F-]{36})["']/)?.[1] ?? null;
}

export class IbuClient {
  private key: string | null;
  private fetcher: typeof fetch;
  private onKey?: (key: string) => Promise<void>;
  private requests = new Map<string, Promise<unknown>>();
  keyRefreshed = false;

  constructor(options: { key?: string | null; fetcher?: typeof fetch; onKey?: (key: string) => Promise<void> } = {}) {
    this.key = options.key ?? null; this.fetcher = options.fetcher ?? fetch; this.onKey = options.onKey;
  }

  private async fetch(url: string, headers?: Record<string, string>) {
    let response;
    try { response = await this.fetcher(url, { headers, cache: "no-store", signal: AbortSignal.timeout(10_000), redirect: "error" }); }
    catch { throw new IbuError("IBU injoignable ou délai de réponse dépassé."); }
    if (response.status === 429) {
      const raw = response.headers.get("retry-after");
      const seconds = raw && /^\d+$/.test(raw) ? Number(raw) : raw ? Math.ceil((Date.parse(raw) - Date.now()) / 1000) : 1800;
      throw new IbuError("IBU limite les appels (429). La synchronisation reprendra après une pause.", 429, Number.isFinite(seconds) ? Math.min(86400, Math.max(300, seconds)) : 1800);
    }
    if (response.status === 403) throw new IbuError("L’IBU refuse l’accès (403). La saisie manuelle reste disponible.", 403, 3600);
    return response;
  }

  private async refreshKey() {
    const page = await this.fetch(SITE);
    if (!page.ok) throw new IbuError(`Site IBU indisponible (${page.status}).`);
    const html = await page.text();
    let key = findPublicIbuKey(html);
    const scripts = [...html.matchAll(/<script[^>]*\ssrc=["']?([^"'\s>]+\.js(?:\?[^"'\s>]*)?)/gi)]
      .map((match) => new URL(match[1], SITE))
      .filter((url) => url.origin === new URL(SITE).origin && /\/(?:app[~.-]|main[~.-])[^/]*\.js$/.test(url.pathname)).slice(0, 16);
    for (const script of scripts) {
      if (key) break;
      const response = await this.fetch(script.href);
      if (response.ok) key = findPublicIbuKey(await response.text());
    }
    if (!key) throw new IbuError("Clé publique IBU introuvable : le site a peut-être changé.", 401, 3600);
    this.key = key; this.keyRefreshed = true;
    if (this.onKey) await this.onKey(key);
  }

  async get<T>(endpoint: "Events" | "Competitions" | "Cups" | "CupResults" | "Results", params: Record<string, string>): Promise<T> {
    const url = new URL(endpoint, BASE); url.search = new URLSearchParams(params).toString();
    const existing = this.requests.get(url.href);
    if (existing) return existing as Promise<T>;
    const request = this.request<T>(url.href);
    this.requests.set(url.href, request);
    return request;
  }

  private async request<T>(url: string): Promise<T> {
    if (!this.key) await this.refreshKey();
    let response = await this.fetch(url, { apikey: this.key!, Accept: "application/json" });
    if (response.status === 401) {
      await this.refreshKey();
      response = await this.fetch(url, { apikey: this.key!, Accept: "application/json" });
    }
    if (response.status === 401) throw new IbuError("Clé publique refusée par l’IBU (401), même après renouvellement.", 401, 3600);
    if (!response.ok) throw new IbuError(`API IBU indisponible (${response.status}).`);
    try { return await response.json() as T; }
    catch { throw new IbuError("Réponse IBU illisible : les dernières données sont conservées."); }
  }
}
