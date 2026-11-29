"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase/client";
import PushReminderButton from "@/components/PushReminderButton";

type Preferences = { results_enabled: boolean; weekend_enabled: boolean };

export default function BiathlonAlertsPanel() {
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) return;
        const response = await fetch("/api/biathlon/notifications", { headers: { Authorization: `Bearer ${session.access_token}` } });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        if (active) setPreferences(data);
      } catch (failure) { if (active) setError(failure instanceof Error ? failure.message : "Préférences indisponibles."); }
    }
    void load(); return () => { active = false; };
  }, []);
  async function save(next: Preferences) {
    setBusy(true); setError("");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error("Reconnectez-vous.");
      const response = await fetch("/api/biathlon/notifications", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` }, body: JSON.stringify(next) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      setPreferences(data);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Enregistrement impossible."); }
    finally { setBusy(false); }
  }
  return (
    <details className="rounded-xl border border-[#42536A] p-4">
      <summary className="cursor-pointer font-semibold text-[#E5C4A8]">Mes notifications biathlon</summary>
      <p className="my-3 text-sm text-slate-300">Pour les courses où vous avez pronostiqué : vos points après le résultat officiel, puis votre classement général à la fin de chaque étape.</p>
      {preferences && <fieldset disabled={busy} className="mb-4 space-y-3 text-sm">
        <legend className="sr-only">Choix des notifications sur tous mes appareils</legend>
        <label className="flex items-center gap-3"><input type="checkbox" checked={preferences.results_enabled} onChange={(event) => void save({ ...preferences, results_enabled: event.target.checked })} />Mes points après chaque course</label>
        <label className="flex items-center gap-3"><input type="checkbox" checked={preferences.weekend_enabled} onChange={(event) => void save({ ...preferences, weekend_enabled: event.target.checked })} />Mon classement général après chaque étape</label>
      </fieldset>}
      <PushReminderButton biathlon />
      {error && <p role="alert" className="mt-3 text-sm text-amber-200">{error}</p>}
    </details>
  );
}
