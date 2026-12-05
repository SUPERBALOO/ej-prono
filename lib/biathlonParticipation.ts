import type { SupabaseClient } from "@supabase/supabase-js";

export type BiathlonParticipation = { total: number; races: Record<string, number> };

export async function getBiathlonParticipation(db: SupabaseClient, season: string): Promise<BiathlonParticipation> {
  const result = await db.rpc("biathlon_participation", { p_season: season });
  if (!result.error) return result.data as BiathlonParticipation;
  if (result.error.code !== "PGRST202") throw result.error;

  // Migration SQL absente : compter côté serveur, sans lire ni exposer les choix.
  const users = new Set<string>();
  const races: Record<string, number> = {};
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await db.from("biathlon_predictions")
      .select("race_id,user_id,race:biathlon_races!inner(season,status)")
      .eq("race.season", season).neq("race.status", "draft")
      .order("race_id").order("user_id").range(offset, offset + pageSize - 1);
    if (error) throw error;
    for (const row of data ?? []) {
      users.add(row.user_id);
      races[row.race_id] = (races[row.race_id] ?? 0) + 1;
    }
    if (!data || data.length < pageSize) break;
  }
  return { total: users.size, races };
}
