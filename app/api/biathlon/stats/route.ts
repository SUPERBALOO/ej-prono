import { BiathlonError, biathlonFailure, biathlonSession } from "@/lib/biathlonServer";

export async function GET(request: Request) {
  try {
    const { db } = await biathlonSession(request);
    const raceId = new URL(request.url).searchParams.get("raceId");
    if (!raceId || raceId.length > 150) throw new BiathlonError("Course manquante.");
    const { data, error } = await db.rpc("biathlon_prediction_stats", { p_race_id: raceId });
    if (error) throw error;
    return Response.json(data, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return biathlonFailure(error); }
}
