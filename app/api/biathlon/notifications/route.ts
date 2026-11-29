import { BiathlonError, biathlonFailure, biathlonSession } from "@/lib/biathlonServer";

export async function GET(request: Request) {
  try {
    const { db, user } = await biathlonSession(request);
    const { data, error } = await db.from("biathlon_notification_preferences").select("results_enabled,weekend_enabled").eq("user_id", user.id).maybeSingle();
    if (error) throw error;
    return Response.json(data ?? { results_enabled: true, weekend_enabled: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return biathlonFailure(error); }
}

export async function POST(request: Request) {
  try {
    const { db, user } = await biathlonSession(request);
    const body = await request.json();
    if (!body || typeof body.results_enabled !== "boolean" || typeof body.weekend_enabled !== "boolean") throw new BiathlonError("Préférences invalides.");
    const { error } = await db.from("biathlon_notification_preferences").upsert({ user_id: user.id, results_enabled: body.results_enabled, weekend_enabled: body.weekend_enabled });
    if (error) throw error;
    return Response.json({ results_enabled: body.results_enabled, weekend_enabled: body.weekend_enabled });
  } catch (error) { return biathlonFailure(error); }
}
