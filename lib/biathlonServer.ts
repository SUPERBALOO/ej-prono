import { createClient } from "@supabase/supabase-js";

export class BiathlonError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export async function biathlonSession(request: Request) {
  const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
  if (!token) throw new BiathlonError("Connectez-vous pour accéder au biathlon.", 401);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new BiathlonError("Configuration Supabase manquante.", 503);
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: { user }, error } = await db.auth.getUser(token);
  if (error || !user) throw new BiathlonError("Session expirée. Reconnectez-vous.", 401);
  const { data: profile, error: profileError } = await db.from("profiles").select("is_admin").eq("id", user.id).single();
  if (profileError) throw new BiathlonError("Impossible de vérifier le profil.", 503);
  return { db, user, isAdmin: profile?.is_admin === true };
}

export function biathlonFailure(error: unknown) {
  if (error instanceof BiathlonError) return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof SyntaxError) return Response.json({ error: "Le JSON envoyé est invalide." }, { status: 400 });
  const detail = error as { code?: string; message?: string };
  if (["42P01", "PGRST202", "PGRST205"].includes(detail?.code ?? "")) {
    return Response.json({ error: "Une migration biathlon est manquante. Après biathlon.sql et biathlon_ibu.sql, exécutez supabase/biathlon_live_notifications.sql dans Supabase." }, { status: 503 });
  }
  if (detail?.code === "P0001") return Response.json({ error: detail.message }, { status: 409 });
  if (detail?.code === "23505") return Response.json({ error: "Cette course ou ce concurrent existe déjà." }, { status: 409 });
  console.error("Biathlon:", error);
  return Response.json({ error: "Impossible de traiter la demande biathlon. Réessayez." }, { status: 500 });
}
