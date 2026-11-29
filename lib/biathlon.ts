export const DISCIPLINES = {
  sprint: "Sprint",
  pursuit: "Poursuite",
  individual: "Individuel",
  mass_start: "Mass start",
  relay: "Relais",
  mixed_relay: "Relais mixte",
  single_mixed_relay: "Relais mixte simple",
} as const;

export type Discipline = keyof typeof DISCIPLINES;
export type Category = "men" | "women" | "mixed";
export const CATEGORIES: Record<Category, string> = {
  men: "Hommes", women: "Femmes", mixed: "Mixte",
};
export type RaceStatus = "draft" | "open" | "official" | "cancelled";
export type Entry = {
  competitor_id: string;
  name: string;
  nation: string;
  specialty_rank: number | null;
  odds: number | null;
  result_rank: number | null;
};
export type Prediction = {
  race_id: string;
  picks: string[];
};
export type Race = {
  id: string;
  name: string;
  season: string;
  discipline: Discipline;
  category: Category;
  starts_at: string;
  prediction_deadline?: string | null;
  ibu_race_id?: string | null;
  ibu_event_id?: string | null;
  ibu_schedule_status?: string | null;
  ibu_result_status?: string | null;
  ibu_is_live?: boolean | null;
  status: RaceStatus;
  ranking_season: string;
  opened_at: string | null;
  entries: Entry[];
};
export type RankingRow = {
  user_id: string;
  pseudo: string;
  points: number;
  exact_positions: number;
  podium_hits: number;
  races: number;
  rank: number;
};

export function isRelay(discipline: Discipline) {
  return discipline === "relay" || discipline === "mixed_relay" || discipline === "single_mixed_relay";
}

export function biathlonRaceLabel(race: Pick<Race, "status" | "starts_at" | "prediction_deadline" | "ibu_schedule_status" | "ibu_result_status" | "ibu_is_live">, now: number) {
  if (race.status === "draft") return "Brouillon";
  if (race.status === "cancelled") return "Annulée";
  if (race.status === "official") return "Résultat officiel";
  const start = Date.parse(race.starts_at);
  if (start > now) return Math.min(start, Date.parse(race.prediction_deadline ?? race.starts_at)) > now ? "Pronostics ouverts" : "Pronostics fermés · départ reporté";
  if (race.ibu_schedule_status === "FINISHED" || ["OFFICIAL", "UNOFFICIAL", "PROVISIONAL"].includes(race.ibu_result_status ?? "")) return "En attente du résultat officiel";
  if (race.ibu_is_live === true || ["RUNNING", "LIVE", "IN_PROGRESS"].includes(race.ibu_schedule_status ?? "")) return "Course en cours";
  // Sans confirmation récente de la source, on n'invente pas une fin de course selon sa durée.
  return "Départ prévu passé · en attente d’informations IBU";
}

export function biathlonOdds(rank: number | null, discipline: Discipline): number {
  if (rank !== null && (!Number.isInteger(rank) || rank < 1)) {
    throw new Error("Le rang doit être un entier positif ou null.");
  }
  if (isRelay(discipline)) {
    if (rank === null || rank > 10) return 5;
    if (rank <= 3) return 2;
    if (rank <= 6) return 3;
    return 4;
  }
  if (rank === null || rank > 40) return 12;
  if (rank <= 3) return 5;
  if (rank <= 10) return 6;
  if (rank <= 20) return 8;
  return 10;
}

export function scorePodium(picks: readonly string[], entries: readonly Entry[]) {
  if (picks.length !== 3 || new Set(picks).size !== 3) {
    throw new Error("Choisissez trois concurrents distincts dans l’ordre.");
  }
  return picks.map((id, index) => {
    const entry = entries.find((item) => item.competitor_id === id);
    if (!entry || entry.odds === null || entry.odds < 1) {
      throw new Error("Concurrent absent ou cote non figée.");
    }
    const hit = entry.result_rank !== null && entry.result_rank >= 1 && entry.result_rank <= 3;
    const exact = hit && entry.result_rank === index + 1;
    return { id, points: hit ? entry.odds * (exact ? 2 : 1) : 0, hit, exact };
  });
}

export function seasonAt(date: Date = new Date()): string {
  const year = date.getUTCFullYear() - (date.getUTCMonth() < 6 ? 1 : 0);
  return `${year}-${year + 1}`;
}

export function previousSeason(season: string): string {
  const year = Number(season.slice(0, 4));
  return `${year - 1}-${year}`;
}

export function validSeason(season: unknown): season is string {
  if (typeof season !== "string" || !/^20\d{2}-20\d{2}$/.test(season)) return false;
  return Number(season.slice(5)) === Number(season.slice(0, 4)) + 1;
}

export type RaceInput = {
  id?: string;
  name: string;
  season: string;
  discipline: Discipline;
  category: Category;
  starts_at: string;
  ranking_season: string;
  entries: Pick<Entry, "competitor_id" | "name" | "nation" | "specialty_rank">[];
};

export function validateRaceInput(value: unknown): RaceInput {
  if (!value || typeof value !== "object") throw new Error("Course invalide.");
  const race = value as RaceInput;
  if (typeof race.name !== "string" || !race.name.trim() || race.name.length > 200) throw new Error("Nom de course requis (200 caractères maximum).");
  if (!validSeason(race.season)) throw new Error("Saison attendue : 2026-2027.");
  if (!Object.hasOwn(DISCIPLINES, race.discipline)) throw new Error("Spécialité inconnue.");
  if (!Object.hasOwn(CATEGORIES, race.category)) throw new Error("Catégorie inconnue.");
  if ((race.discipline === "mixed_relay" || race.discipline === "single_mixed_relay") !== (race.category === "mixed")) {
    throw new Error("La catégorie mixte est réservée aux deux relais mixtes.");
  }
  if (!Number.isFinite(Date.parse(race.starts_at)) || Date.parse(race.starts_at) <= Date.now()) throw new Error("Le départ doit être dans le futur.");
  if (race.ranking_season !== race.season && race.ranking_season !== previousSeason(race.season)) throw new Error("Le classement doit provenir de cette saison ou de la précédente.");
  if (!Array.isArray(race.entries) || race.entries.length < 3 || race.entries.length > 300) throw new Error("Entre 3 et 300 concurrents sont requis.");
  const ids = new Set<string>();
  for (const entry of race.entries) {
    if (typeof entry.competitor_id !== "string" || !entry.competitor_id.trim() || entry.competitor_id.length > 100 || ids.has(entry.competitor_id)) throw new Error("Identifiants concurrents manquants ou en double.");
    if (typeof entry.name !== "string" || !entry.name.trim() || entry.name.length > 200) throw new Error("Nom de concurrent invalide.");
    if (typeof entry.nation !== "string" || entry.nation.length > 10) throw new Error("Code nation invalide.");
    biathlonOdds(entry.specialty_rank, race.discipline);
    ids.add(entry.competitor_id);
  }
  return race;
}
