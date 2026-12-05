import { randomUUID } from "node:crypto";
import { CATEGORIES, DISCIPLINES, seasonAt, validSeason, validateRaceInput } from "@/lib/biathlon";
import { BiathlonError, biathlonFailure, biathlonSession } from "@/lib/biathlonServer";
import { IBU_HEALTH_COLUMNS } from "@/lib/syncIbu";
import { getBiathlonParticipation } from "@/lib/biathlonParticipation";

export async function GET(request: Request) {
  try {
    const { db, user, isAdmin } = await biathlonSession(request);
    const params = new URL(request.url).searchParams;
    const season = params.get("season") || seasonAt();
    const discipline = params.get("discipline");
    const category = params.get("category");
    if (!validSeason(season)) throw new BiathlonError("Saison invalide.");
    if (discipline && !Object.hasOwn(DISCIPLINES, discipline)) throw new BiathlonError("Spécialité inconnue.");
    if (category && !Object.hasOwn(CATEGORIES, category)) throw new BiathlonError("Catégorie inconnue.");

    const query = db.from("biathlon_races")
      .select("*,entries:biathlon_entries(competitor_id,name,nation,specialty_rank,odds,result_rank)")
      .eq("season", season).order("starts_at").limit(300);
    const [races, predictions, rankings, ibu, participation] = await Promise.all([
      query,
      db.from("biathlon_predictions").select("race_id,picks,race:biathlon_races!inner(season)").eq("user_id", user.id).eq("race.season", season),
      db.rpc("biathlon_ranking", { p_season: season, p_discipline: discipline, p_category: category }),
      isAdmin ? db.from("biathlon_ibu_state").select(IBU_HEALTH_COLUMNS).eq("id", true).single() : Promise.resolve({ data: null, error: null }),
      getBiathlonParticipation(db, season).then((data) => ({ data })).catch(() => {
        console.error("Comptage des participants biathlon indisponible");
        return { data: null };
      }),
    ]);
    for (const result of [races, predictions, rankings]) if (result.error) throw result.error;
    const visibleRaces = (races.data ?? []).filter((race) => isAdmin || race.status !== "draft" ||
      (race.ibu_race_id && Date.parse(race.starts_at) > Date.now())).map((race) =>
        !isAdmin && race.status === "draft" ? { ...race, entries: [] } : race);
    return Response.json({ races: visibleRaces, predictions: predictions.data, ranking: rankings.data, isAdmin, userId: user.id,
      ibu: ibu.data, ibuSetupRequired: isAdmin && !!ibu.error, participation: participation.data }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) { return biathlonFailure(error); }
}

export async function POST(request: Request) {
  try {
    const { db, user, isAdmin } = await biathlonSession(request);
    const body = await request.json();
    if (!body || typeof body !== "object") throw new BiathlonError("Demande invalide.");
    if (body.action === "save") {
      if (typeof body.raceId !== "string" || !Array.isArray(body.picks) || body.picks.length !== 3 ||
        body.picks.some((id: unknown) => typeof id !== "string" || !id) || new Set(body.picks).size !== 3) {
        throw new BiathlonError("Choisissez trois concurrents distincts dans l’ordre.");
      }
      const { error } = await db.rpc("biathlon_save_prediction", { p_race_id: body.raceId, p_user_id: user.id, p_picks: body.picks });
      if (error) throw error;
    } else {
      if (!isAdmin) throw new BiathlonError("Action réservée aux administrateurs.", 403);
      if (body.action === "create") {
        let race;
        try { race = validateRaceInput(body.race); }
        catch (error) { throw new BiathlonError(error instanceof Error ? error.message : "Course invalide."); }
        const { data, error } = await db.rpc("biathlon_create_race", { p_race: { ...race, id: randomUUID() } });
        if (error) throw error;
        return Response.json({ success: true, raceId: data });
      }
      if (typeof body.raceId !== "string" || !body.raceId) throw new BiathlonError("Course manquante.");
      let result;
      switch (body.action) {
        case "open": result = await db.rpc("biathlon_open_race", { p_race_id: body.raceId }); break;
        case "cancel": result = await db.rpc("biathlon_cancel_race", { p_race_id: body.raceId }); break;
        case "settle":
          if (!Array.isArray(body.results) || body.results.length > 300 || body.results.some((entry: { competitor_id?: unknown; rank?: unknown } | null) =>
            !entry || typeof entry.competitor_id !== "string" ||
            (entry.rank !== null && (!Number.isSafeInteger(entry.rank) || Number(entry.rank) < 1)))) {
            throw new BiathlonError("Résultats invalides : identifiant et rang entier positif ou null requis.");
          }
          result = await db.rpc("biathlon_settle_race", { p_race_id: body.raceId, p_results: body.results }); break;
        default: throw new BiathlonError("Action inconnue.");
      }
      if (result.error) throw result.error;
    }
    return Response.json({ success: true });
  } catch (error) { return biathlonFailure(error); }
}
