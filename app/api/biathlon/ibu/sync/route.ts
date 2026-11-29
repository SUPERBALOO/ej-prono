import { timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { validSeason } from "@/lib/biathlon";
import { BiathlonError, biathlonFailure, biathlonSession } from "@/lib/biathlonServer";
import { IbuError } from "@/lib/ibu";
import { syncIbu } from "@/lib/syncIbu";
import { sendBiathlonNotifications } from "@/lib/biathlonNotifications";

export const maxDuration = 300;

function isScheduler(request: Request) {
  const secret = process.env.CRON_SECRET;
  const actual = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!secret || !actual) return false;
  const expected = Buffer.from(secret); const received = Buffer.from(actual);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export async function POST(request: Request) {
  try {
    let db;
    if (isScheduler(request)) {
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!url || !key) throw new BiathlonError("Configuration Supabase manquante.", 503);
      db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    } else {
      const session = await biathlonSession(request);
      if (!session.isAdmin) throw new BiathlonError("Action réservée aux administrateurs.", 403);
      db = session.db;
    }
    const season = new URL(request.url).searchParams.get("season") || undefined;
    if (season && !validSeason(season)) throw new BiathlonError("Saison invalide.");
    let result;
    try { result = await syncIbu(db, season); }
    finally {
      // Le résultat validé ne dépend pas de la disponibilité du service push.
      try { await sendBiathlonNotifications(db); }
      catch { console.error("Notifications biathlon en attente : vérifier les variables VAPID et la migration biathlon_live_notifications.sql"); }
    }
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof IbuError) return Response.json({ error: error.message }, { status: error.status, headers: { "Cache-Control": "no-store", "Retry-After": String(error.retryAfter) } });
    return biathlonFailure(error);
  }
}
