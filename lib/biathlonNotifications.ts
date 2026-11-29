import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import webPush, { type PushSubscription, type WebPushError } from "web-push";

type PendingPush = { id: string; user_id: string; endpoint: string; kind: "race" | "weekend"; reference: string; payload: Record<string, unknown>; attempts: number };
type PushSender = (subscription: PushSubscription, payload: string) => Promise<unknown>;

export async function sendBiathlonNotifications(db: SupabaseClient, sender?: PushSender) {
  if (!sender) {
    const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    const privateKey = process.env.VAPID_PRIVATE_KEY;
    if (!publicKey || !privateKey) throw new Error("Notifications biathlon en attente : variables VAPID manquantes.");
    webPush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:contact@ej-prono.app", publicKey, privateKey);
    sender = (subscription, payload) => webPush.sendNotification(subscription, payload, { TTL: 86400, timeout: 10_000 });
  }
  const token = randomUUID();
  const claimed = await db.rpc("biathlon_claim_push", { p_token: token });
  if (claimed.error) throw claimed.error;
  const rows = (claimed.data ?? []) as PendingPush[];
  let sent = 0, failed = 0, skipped = 0;

  async function finish(row: PendingPush, values: Record<string, unknown>) {
    const result = await db.from("biathlon_push_outbox").update({ ...values, lease_token: null, lease_until: null }).eq("id", row.id).eq("lease_token", token);
    if (result.error) throw result.error;
  }
  async function deliver(row: PendingPush) {
    try {
      const [subscription, preference, race] = await Promise.all([
        db.from("push_subscriptions").select("subscription,enabled").eq("endpoint", row.endpoint).eq("user_id", row.user_id).maybeSingle(),
        db.from("biathlon_notification_preferences").select("results_enabled,weekend_enabled").eq("user_id", row.user_id).maybeSingle(),
        row.kind === "race" ? db.from("biathlon_races").select("status").eq("id", row.reference).maybeSingle() : Promise.resolve({ data: null, error: null }),
      ]);
      for (const result of [subscription, preference, race]) if (result.error) throw result.error;
      const optedOut = row.kind === "race" ? preference.data?.results_enabled === false : preference.data?.weekend_enabled === false;
      if (!subscription.data?.enabled || optedOut || (row.kind === "race" && race.data?.status !== "official")) {
        await finish(row, { status: "skipped" }); skipped++; return;
      }
      await sender!(subscription.data.subscription as PushSubscription, JSON.stringify({ ...row.payload, icon: "/icon-192.png", badge: "/icon-192.png" }));
      await finish(row, { status: "sent", sent_at: new Date().toISOString(), last_error: null }); sent++;
    } catch (error) {
      const code = (error as WebPushError).statusCode;
      if (code === 404 || code === 410) {
        const disabled = await db.from("push_subscriptions").update({ enabled: false, updated_at: new Date().toISOString() }).eq("endpoint", row.endpoint).eq("user_id", row.user_id);
        if (disabled.error) console.error("Désactivation abonnement biathlon impossible");
        await finish(row, { status: "skipped", last_error: "Abonnement expiré" }); skipped++;
      } else {
        const permanent = row.attempts >= 5 || (code !== undefined && code >= 400 && code < 500 && code !== 429);
        await finish(row, { status: permanent ? "failed" : "pending", available_at: new Date(Date.now() + 5 * 60_000).toISOString(), last_error: code ? `Service push : ${code}` : "Envoi temporairement impossible" }); failed++;
      }
    }
  }
  for (let offset = 0; offset < rows.length; offset += 5) {
    const results = await Promise.allSettled(rows.slice(offset, offset + 5).map(deliver));
    if (results.some((result) => result.status === "rejected")) console.error("Enregistrement de notifications biathlon impossible ; reprise après expiration du verrou");
  }
  return { sent, failed, skipped };
}
