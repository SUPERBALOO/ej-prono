"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import BiathlonRaceCard from "@/components/BiathlonRaceCard";
import BiathlonAdminPanel, { type AdminAction } from "@/components/BiathlonAdminPanel";
import BiathlonIbuPanel from "@/components/BiathlonIbuPanel";
import BiathlonNewsPanel from "@/components/BiathlonNewsPanel";
import BiathlonAlertsPanel from "@/components/BiathlonAlertsPanel";
import type { IbuHealth } from "@/lib/syncIbu";
import { supabase } from "@/lib/supabase/client";
import { CATEGORIES, DISCIPLINES, previousSeason, seasonAt, validSeason, type Category, type Discipline, type Prediction, type Race, type RankingRow } from "@/lib/biathlon";

type Payload = { races: Race[]; predictions: Prediction[]; ranking: RankingRow[]; isAdmin: boolean; userId: string; ibu: IbuHealth | null; ibuSetupRequired: boolean; participation: { total: number; races: Record<string, number> } | null };
const selectClass = "min-w-0 w-full max-w-full rounded-lg border border-[#62738A] bg-[#2F3F54] px-3 py-3 text-white";

export default function BiathlonPage() {
  return <Suspense fallback={<p className="min-h-screen bg-[#1E3047] p-10 text-white">Chargement du biathlon…</p>}><BiathlonContent /></Suspense>;
}

function BiathlonContent() {
  const router = useRouter();
  const params = useSearchParams();
  const [season, setSeason] = useState(() => validSeason(params.get("season")) ? params.get("season")! : seasonAt());
  const [discipline, setDiscipline] = useState<Discipline | "">("");
  const [category, setCategory] = useState<Category | "">("");
  const [tab, setTab] = useState<"races" | "ranking">(() => params.get("view") === "ranking" ? "ranking" : "races");
  const [payload, setPayload] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [showAllUpcoming, setShowAllUpcoming] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const requestVersion = useRef(0);
  const pendingMutation = useRef(false);

  const api = useCallback(async (body?: AdminAction | { action: "save"; raceId: string; picks: string[] }) => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) { router.replace("/connexion"); throw new Error("Connexion requise."); }
    const params = new URLSearchParams({ season });
    if (discipline) params.set("discipline", discipline);
    if (category) params.set("category", category);
    const response = await fetch(`/api/biathlon?${params}`, {
      method: body ? "POST" : "GET", cache: "no-store",
      headers: { Authorization: `Bearer ${session.access_token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json();
    if (response.status === 401) router.replace("/connexion");
    if (!response.ok) throw new Error(data.error || "Impossible de charger le biathlon.");
    return data;
  }, [season, discipline, category, router]);

  const refresh = useCallback(() => {
    const version = ++requestVersion.current;
    return api().then((data: Payload) => {
      if (version === requestVersion.current) { setPayload(data); setError(""); }
    }).catch((failure: unknown) => {
      if (version === requestVersion.current) setError(failure instanceof Error ? failure.message : "Chargement impossible.");
    }).finally(() => { if (version === requestVersion.current) setLoading(false); });
  }, [api]);

  useEffect(() => {
    void refresh();
    const poll = window.setInterval(() => {
      if (!pendingMutation.current && document.visibilityState === "visible") void refresh();
    }, 30_000);
    const clock = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => { window.clearInterval(poll); window.clearInterval(clock); };
  }, [refresh]);

  async function mutate(body: AdminAction | { action: "save"; raceId: string; picks: string[] }) {
    requestVersion.current++;
    pendingMutation.current = true; setSaving(true); setNotice("");
    try {
      await api(body);
      setNotice(body.action === "save" ? "Votre podium a bien été enregistré." : "Modification enregistrée.");
      await refresh();
    } finally { pendingMutation.current = false; setSaving(false); }
  }

  const visibleRaces = (payload?.races ?? []).filter((race) =>
    (race.status !== "draft" || (race.ibu_race_id && Date.parse(race.starts_at) > now)) &&
    (!discipline || race.discipline === discipline) && (!category || race.category === category));
  const upcomingRaces = visibleRaces.filter((race) => Date.parse(race.starts_at) > now && ["draft", "open"].includes(race.status));
  const currentRaces = visibleRaces.filter((race) => race.status === "open" && Date.parse(race.starts_at) <= now);
  const pastRaces = visibleRaces.filter((race) => ["official", "cancelled"].includes(race.status))
    .sort((a, b) => Date.parse(b.starts_at) - Date.parse(a.starts_at));
  const predictions = new Map((payload?.predictions ?? []).map((prediction) => [prediction.race_id, prediction]));
  const currentSeason = seasonAt();
  const nextYear = Number(currentSeason.slice(0, 4)) + 1;

  return (
    <div className="min-h-screen min-w-0 bg-[#1E3047] text-white">
      <Sidebar />
      <main className="min-w-0 px-4 pb-12 pt-20 md:ml-64 md:px-8 md:pt-10">
        <div className="mx-auto min-w-0 max-w-6xl space-y-6">
          <header>
            <p className="text-sm font-semibold uppercase tracking-widest text-[#E5C4A8]">EJ Prono · sports d’hiver</p>
            <h1 className="mt-2 text-4xl font-bold">Biathlon</h1>
            {payload?.participation && <p className="mt-2 text-sm font-semibold text-[#E5C4A8]">{payload.participation.total} participant{payload.participation.total === 1 ? "" : "s"} · saison {season}</p>}
            <p className="mt-3 max-w-3xl text-slate-300">Choisissez trois {discipline && discipline.includes("relay") ? "nations" : "concurrents"} dans l’ordre. Un podium trouvé rapporte la cote, une position exacte la double.</p>
          </header>

          <BiathlonNewsPanel />
          <BiathlonAlertsPanel />

          <details className="rounded-xl border border-[#42536A] p-4 text-sm">
            <summary className="cursor-pointer font-semibold text-[#E5C4A8]">Comment sont calculés les points ?</summary>
            <div className="mt-4 space-y-3 text-slate-200">
              <p>Chaque cote dépend du classement de la spécialité et de la catégorie de la course. Elle est figée pour tous les joueurs à l’ouverture des pronostics.</p>
              <div className="overflow-x-auto"><table className="w-full text-left">
                <caption className="mb-2 text-left font-bold">Points de base par rang dans la spécialité</caption>
                <thead><tr><th className="p-2">Rang individuel</th><th className="p-2">Cote</th><th className="p-2">Rang relais</th><th className="p-2">Cote</th></tr></thead>
                <tbody>{[["1–3", 5, "1–3", 2], ["4–10", 6, "4–6", 3], ["11–20", 8, "7–10", 4], ["21–40", 10, "11+ / non classé", 5], ["41+ / non classé", 12, "—", "—"]].map((row, index) =>
                  <tr key={index} className="border-t border-[#42536A]">{row.map((cell, i) => <td className="p-2" key={i}>{cell}</td>)}</tr>)}</tbody>
              </table></div>
              <p>Sur le podium à une autre place : cote × 1. À la place annoncée : cote × 2. Hors podium, non partant, abandon ou disqualification : 0. Aucun bonus supplémentaire pour un trio exact.</p>
              <p>Exemple : un biathlète classé 15e en sprint vaut 8 points. S’il termine à la position pronostiquée, il rapporte 16 points.</p>
              <p>Avant le premier résultat de la spécialité, le classement final de la saison précédente sert de référence. Les relais hommes, femmes, mixtes et mixtes simples ont leurs propres cotes.</p>
              <p>Les points officiels alimentent le classement de chaque spécialité et le général. Les hommes et les femmes sont réunis par défaut ; le filtre de catégorie permet de les distinguer. Les courses annulées sont neutralisées. Les égalités de points partagent le même rang.</p>
            </div>
          </details>

          <div className="flex flex-wrap gap-3">
            <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm"><span>Saison</span><select disabled={saving} value={season} onChange={(event) => { setLoading(true); setPayload(null); setSeason(event.target.value); }} className={selectClass}>
              {[previousSeason(currentSeason), currentSeason, `${nextYear}-${nextYear + 1}`].map((value) => <option key={value}>{value}</option>)}
            </select></label>
            <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm"><span>Spécialité</span><select disabled={saving} value={discipline} onChange={(event) => { setLoading(true); setPayload(null); setDiscipline(event.target.value as Discipline | ""); }} className={selectClass}>
              <option value="">Toutes · classement général</option>
              {Object.entries(DISCIPLINES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select></label>
            <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm"><span>Catégorie</span><select disabled={saving} value={category} onChange={(event) => { setLoading(true); setPayload(null); setCategory(event.target.value as Category | ""); }} className={selectClass}>
              <option value="">Toutes les catégories</option>
              {Object.entries(CATEGORIES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select></label>
            <button onClick={() => void refresh()} disabled={loading || saving} className="self-end rounded-lg border border-[#62738A] bg-[#2F3F54] px-3 py-3 text-white disabled:opacity-50">Actualiser</button>
          </div>

          <div className="flex flex-wrap gap-2" aria-label="Vues du biathlon">
            <button aria-pressed={tab === "races"} onClick={() => setTab("races")} className={`rounded-lg px-5 py-3 font-semibold ${tab === "races" ? "bg-[#D8AA82] text-[#172536]" : "bg-[#2F3F54]"}`}>Courses et pronostics</button>
            <button aria-pressed={tab === "ranking"} onClick={() => setTab("ranking")} className={`rounded-lg px-5 py-3 font-semibold ${tab === "ranking" ? "bg-[#D8AA82] text-[#172536]" : "bg-[#2F3F54]"}`}>Classement</button>
          </div>
          {notice && <p role="status" className="rounded-lg bg-green-950 p-3 text-green-200">{notice}</p>}
          {error && <p role="alert" className="rounded-lg border border-red-400 p-4 text-red-200">{error}</p>}
          {loading ? <p role="status" className="py-8 text-slate-300">Chargement du biathlon…</p> : payload && <>
            {payload.isAdmin && <BiathlonIbuPanel health={payload.ibu} setupRequired={payload.ibuSetupRequired} season={season} now={now} onRefresh={refresh} />}
            {tab === "races" ? (
              visibleRaces.length ? <div className="min-w-0 space-y-6">
                {upcomingRaces.length > 0 && <section className="min-w-0 space-y-4" aria-labelledby="upcoming-races-title">
                  <h2 id="upcoming-races-title" className="text-xl font-bold">Prochaines courses</h2>
                  <div className="grid min-w-0 grid-cols-1 items-start gap-5 lg:grid-cols-2">
                    {(showAllUpcoming ? upcomingRaces : upcomingRaces.slice(0, 6)).map((race) => {
                      const prediction = predictions.get(race.id);
                      return <BiathlonRaceCard key={`${race.id}:${prediction?.picks.join(",") ?? ""}`} race={race} prediction={prediction}
                        now={now} saving={saving} participants={payload.participation?.races[race.id] ?? (payload.participation ? 0 : undefined)} onSave={(raceId, picks) => mutate({ action: "save", raceId, picks })} />;
                    })}
                  </div>
                  {upcomingRaces.length > 6 && <button aria-expanded={showAllUpcoming} onClick={() => setShowAllUpcoming(!showAllUpcoming)} className="max-w-full rounded-lg border border-[#D8AA82] px-4 py-3 text-sm font-semibold text-[#E5C4A8]">
                    {showAllUpcoming ? "Afficher seulement les 6 prochaines courses" : `Voir tout le calendrier (${upcomingRaces.length} courses à venir)`}
                  </button>}
                </section>}
                {currentRaces.length > 0 && <section className="min-w-0 space-y-4" aria-labelledby="current-races-title">
                  <h2 id="current-races-title" className="text-xl font-bold">Courses en cours · résultats en attente</h2>
                  <div className="grid min-w-0 grid-cols-1 items-start gap-5 lg:grid-cols-2">
                {currentRaces.map((race) => {
                  const prediction = predictions.get(race.id);
                  return <BiathlonRaceCard key={`${race.id}:${prediction?.picks.join(",") ?? ""}`} race={race} prediction={prediction}
                    now={now} saving={saving} participants={payload.participation?.races[race.id] ?? (payload.participation ? 0 : undefined)} onSave={(raceId, picks) => mutate({ action: "save", raceId, picks })} />;
                })}
                  </div>
                </section>}
                {pastRaces.length > 0 && <details className="min-w-0 rounded-xl border border-[#42536A] p-4"
                  onToggle={(event) => setShowHistory(event.currentTarget.open)}>
                  <summary className="cursor-pointer font-semibold text-[#E5C4A8]">Historique des épreuves terminées ou annulées ({pastRaces.length})</summary>
                  {showHistory && <div className="mt-4 grid min-w-0 grid-cols-1 items-start gap-5 lg:grid-cols-2">
                    {pastRaces.map((race) => {
                      const prediction = predictions.get(race.id);
                      return <BiathlonRaceCard key={`${race.id}:${prediction?.picks.join(",") ?? ""}`} race={race} prediction={prediction}
                        now={now} saving={saving} participants={payload.participation?.races[race.id] ?? (payload.participation ? 0 : undefined)} onSave={(raceId, picks) => mutate({ action: "save", raceId, picks })} />;
                    })}
                  </div>}
                </details>}
              </div> : <p className="rounded-xl border border-[#42536A] p-6 text-slate-300">Aucune course au calendrier pour cette sélection.</p>
            ) : (
              <section className="min-w-0 max-w-full overflow-x-auto rounded-xl border border-[#42536A] bg-[#2F3F54] p-4">
                <h2 className="mb-4 text-xl font-bold">{discipline ? DISCIPLINES[discipline] : "Classement général"} · {season}{category ? ` · ${CATEGORIES[category]}` : ""}</h2>
                {payload.ranking.length ? <table className="w-full text-left text-sm">
                  <caption className="sr-only">Classement des joueurs de biathlon</caption>
                  <thead><tr><th className="p-3">Rang</th><th className="p-3">Joueur</th><th className="p-3">Points</th><th className="p-3">Positions exactes</th><th className="p-3">Podiums trouvés</th><th className="p-3">Courses jugées</th></tr></thead>
                  <tbody>{payload.ranking.map((row) => <tr key={row.user_id} className={`border-t border-[#62738A] ${row.user_id === payload.userId ? "bg-[#1E3047]" : ""}`}>
                    <td className="p-3">{row.rank}</td><td className="p-3 font-semibold">{row.pseudo}{row.user_id === payload.userId ? " (vous)" : ""}</td><td className="p-3 font-bold text-[#E5C4A8]">{row.points}</td><td className="p-3">{row.exact_positions}</td><td className="p-3">{row.podium_hits}</td><td className="p-3">{row.races}</td>
                  </tr>)}</tbody>
                </table> : <p className="text-slate-300">Le classement apparaîtra avec les premiers pronostics.</p>}
              </section>
            )}
            {payload.isAdmin && <BiathlonAdminPanel key={season} season={season} races={payload.races} now={now} onAction={mutate} />}
          </>}
        </div>
      </main>
    </div>
  );
}
