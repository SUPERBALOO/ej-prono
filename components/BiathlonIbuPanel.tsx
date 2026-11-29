"use client";

import { useState } from "react";
import { supabase } from "@/lib/supabase/client";
import type { IbuHealth } from "@/lib/syncIbu";

export default function BiathlonIbuPanel({ health, setupRequired, season, now, onRefresh }: {
  health: IbuHealth | null; setupRequired: boolean; season: string; now: number; onRefresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const stalled = health?.status === "running" && (!health.lease_until || Date.parse(health.lease_until) < now);
  const stale = !!health?.last_success && now - Date.parse(health.last_success) > 30 * 60_000;
  const date = (value: string | null | undefined) => value ? new Date(value).toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "short" }) : "Jamais";
  const paused = health?.retry_at && Date.parse(health.retry_at) > now;

  async function synchronize() {
    setBusy(true); setMessage(""); setError("");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error("Reconnectez-vous pour lancer l’import.");
      const response = await fetch(`/api/biathlon/ibu/sync?season=${encodeURIComponent(season)}`, {
        method: "POST", headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Import IBU impossible.");
      setMessage(result.skipped ? result.reason : `${result.opened} course(s) ouverte(s), ${result.settled} résultat(s) publié(s), ${result.draft} brouillon(s).`);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Import IBU impossible."); }
    finally { await onRefresh(); setBusy(false); }
  }

  return (
    <section className="rounded-2xl border border-[#62738A] bg-[#2F3F54] p-5" aria-label="Connexion IBU">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold text-[#E5C4A8]">Connexion IBU</h2>
        <span className={`rounded-full px-3 py-1 text-sm ${health?.status === "error" || stalled || stale ? "bg-amber-950 text-amber-200" : "bg-[#1E3047] text-slate-200"}`}>
          {setupRequired ? "À initialiser" : stalled ? "Dernier import interrompu" : health?.status === "running" ? "Synchronisation en cours" : health?.status === "error" ? "Import en échec" : stale ? "Données à actualiser" : health?.status === "ok" ? "Dernier import réussi" : "Pas encore synchronisé"}
        </span>
      </div>
      <p className="mt-3 text-sm text-slate-300">Clé du site public récupérée automatiquement, renouvelée après un refus. Les dernières données et la saisie manuelle sont conservées en cas de blocage.</p>
      {setupRequired ? <p role="alert" className="mt-3 text-amber-200">Exécutez supabase/biathlon_ibu.sql dans Supabase pour activer l’import.</p> : <>
        <p className="mt-3 text-sm">Dernière tentative : {date(health?.last_attempt)} · Dernier succès : {date(health?.last_success)} (Paris)</p>
        {health?.last_error && <p role="alert" className="mt-3 text-amber-200">{health.last_error} · {health.consecutive_failures} échec(s) consécutif(s).</p>}
        {paused && <p className="mt-2 text-sm text-amber-200">Nouvelle tentative possible à partir du {date(health?.retry_at)} (Paris).</p>}
        {health?.summary?.warnings?.map((warning) => <p key={warning} className="mt-2 text-sm text-amber-200">{warning}</p>)}
        <button disabled={busy || !!paused || (health?.status === "running" && !stalled)} onClick={() => void synchronize()}
          className="mt-4 rounded-lg bg-[#D8AA82] px-4 py-3 font-bold text-[#172536] disabled:opacity-50">{busy ? "Synchronisation IBU…" : `Synchroniser la saison ${season}`}</button>
        <p className="mt-3 text-sm text-slate-300">Automatisation : tâche Supabase à configurer toutes les 5 minutes. Cet indicateur signale les échecs et l’absence de mise à jour depuis 30 minutes.</p>
      </>}
      {message && <p role="status" className="mt-3 text-green-200">{message}</p>}
      {error && <p role="alert" className="mt-3 text-red-200">{error}</p>}
    </section>
  );
}
