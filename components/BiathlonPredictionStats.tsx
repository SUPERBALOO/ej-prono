"use client";

import { useState } from "react";
import { supabase } from "@/lib/supabase/client";

type Stats = { participants: number; visible: boolean; choices: { competitor_id: string; name: string; first: number; second: number; third: number; total: number }[] };

export default function BiathlonPredictionStats({ raceId, closed, participants }: { raceId: string; closed: boolean; participants?: number }) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function load() {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error("Reconnectez-vous.");
      const response = await fetch(`/api/biathlon/stats?raceId=${encodeURIComponent(raceId)}`, { headers: { Authorization: `Bearer ${session.access_token}` } });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      setStats(data);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Statistiques indisponibles."); }
    finally { setBusy(false); }
  }
  return (
    <div className="mt-4 border-t border-[#62738A] pt-4">
      <p className="text-sm text-slate-300">{participants === undefined ? "Nombre de parieurs momentanément indisponible" : `${participants} parieur${participants === 1 ? "" : "s"} sur cette course`}</p>
      {!closed ? <p className="mt-2 text-xs text-slate-300">Les choix des joueurs seront visibles après la fermeture des pronostics.</p> : (
        <details className="mt-3" onToggle={(event) => { if (event.currentTarget.open) void load(); }}>
          <summary className="cursor-pointer text-sm font-semibold text-[#E5C4A8]">Voir les pronostics des joueurs</summary>
          {busy && <p role="status" className="mt-3 text-sm">Chargement…</p>}
          {error && <p role="alert" className="mt-3 text-sm text-amber-200">{error}</p>}
          {stats?.visible && <div className="mt-3 max-h-80 overflow-auto"><table className="w-full text-left text-xs">
            <caption className="mb-2 text-left text-slate-300">Choix de {stats.participants} joueur(s). Le pourcentage indique la part des joueurs ayant sélectionné le concurrent.</caption>
            <thead><tr><th className="p-2">Concurrent</th><th className="p-2">1er</th><th className="p-2">2e</th><th className="p-2">3e</th><th className="p-2">Choisi par</th></tr></thead>
            <tbody>{stats.choices.map((row) => <tr key={row.competitor_id} className="border-t border-[#62738A]">
              <td className="p-2">{row.name}</td><td className="p-2">{row.first}</td><td className="p-2">{row.second}</td><td className="p-2">{row.third}</td><td className="p-2">{row.total} ({stats.participants ? Math.round(row.total / stats.participants * 100) : 0} %)</td>
            </tr>)}</tbody>
          </table>{!stats.choices.length && <p className="text-sm">Aucun pronostic enregistré.</p>}</div>}
          {stats && !stats.visible && <p className="mt-3 text-sm">Les pronostics ne sont pas encore fermés selon l’horloge du serveur.</p>}
        </details>
      )}
    </div>
  );
}
