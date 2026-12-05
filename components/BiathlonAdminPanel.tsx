"use client";

import { useState } from "react";
import { CATEGORIES, DISCIPLINES, biathlonOdds, isRelay, previousSeason, type Category, type Discipline, type Race, type RaceInput } from "@/lib/biathlon";

export type AdminAction =
  | { action: "create"; race: RaceInput }
  | { action: "open" | "cancel"; raceId: string }
  | { action: "settle"; raceId: string; results: { competitor_id: string; rank: number | null }[] };

const fieldClass = "min-w-0 w-full max-w-full rounded-lg border border-[#62738A] bg-[#1E3047] p-3 text-white";
const buttonClass = "rounded-lg bg-[#D8AA82] px-4 py-3 font-bold text-[#172536] disabled:opacity-50";

function ResultForm({ race, busy, run }: { race: Race; busy: boolean; run: (action: AdminAction) => Promise<void> }) {
  const [ranks, setRanks] = useState<Record<string, string>>(() => Object.fromEntries(race.entries.map((entry) => [entry.competitor_id, entry.result_rank?.toString() ?? ""])));
  return (
    <form className="mt-4 space-y-3" onSubmit={(event) => {
      event.preventDefault();
      void run({ action: "settle", raceId: race.id, results: race.entries.map((entry) => ({
        competitor_id: entry.competitor_id, rank: ranks[entry.competitor_id] ? Number(ranks[entry.competitor_id]) : null,
      })) });
    }}>
      <p className="text-sm text-slate-300">Saisir le classement officiel complet. Laisser vide pour un abandon, forfait ou une disqualification. La publication recalcule les points de tous les joueurs.</p>
      <div className="grid max-h-80 gap-2 overflow-y-auto pr-2 sm:grid-cols-2">
        {race.entries.map((entry) => <label key={entry.competitor_id} className="flex items-center justify-between gap-3 text-sm">
          <span>{entry.name}</span>
          <input aria-label={`Rang officiel de ${entry.name}`} type="number" min={1} step={1}
            value={ranks[entry.competitor_id]} placeholder="—" onChange={(event) => setRanks({ ...ranks, [entry.competitor_id]: event.target.value })}
            className={`${fieldClass} max-w-24`} />
        </label>)}
      </div>
      <button disabled={busy} className={buttonClass}>{race.status === "official" ? "Publier la correction officielle" : "Publier les résultats officiels"}</button>
    </form>
  );
}

export default function BiathlonAdminPanel({ season, races, now, onAction }: {
  season: string; races: Race[]; now: number; onAction: (action: AdminAction) => Promise<void>;
}) {
  const [discipline, setDiscipline] = useState<Discipline>("sprint");
  const [category, setCategory] = useState<Category>("men");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [resultRace, setResultRace] = useState<string | null>(null);

  async function run(action: AdminAction) {
    setBusy(true); setError(""); setMessage("");
    try {
      await onAction(action);
      setMessage(action.action === "create" ? "Brouillon créé. Vérifiez les cotes avant d’ouvrir les pronostics." : "Modification enregistrée.");
      if (action.action === "settle") setResultRace(null);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Action impossible."); }
    finally { setBusy(false); }
  }

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const entries = String(form.get("entries")).split(/\r?\n/).filter((line) => line.trim()).map((line) => {
        const parts = line.split(";").map((part) => part.trim());
        if (parts.length !== 4) throw new Error("Chaque ligne doit contenir : identifiant;nom;nation;rang.");
        const [competitor_id, name, nation, rank] = parts;
        return { competitor_id, name, nation, specialty_rank: rank === "" ? null : Number(rank) };
      });
      const startsAt = new Date(String(form.get("starts_at")));
      if (!Number.isFinite(startsAt.getTime())) throw new Error("Date de départ invalide.");
      await run({ action: "create", race: {
        name: String(form.get("name")), season, discipline, category,
        starts_at: startsAt.toISOString(), ranking_season: String(form.get("ranking_season")), entries,
      } });
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Données invalides."); }
  }

  return (
    <details className="rounded-2xl border border-[#62738A] bg-[#2F3F54] p-5">
      <summary className="cursor-pointer text-lg font-bold text-[#E5C4A8]">Administration du biathlon</summary>
      <p className="mt-4 text-sm text-slate-300">Créer une course, renseigner les rangs de sa spécialité, vérifier puis ouvrir les pronostics. Les cotes deviennent immuables à l’ouverture.</p>
      <form onSubmit={create} className="mt-5 grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
        <label className="space-y-2"><span>Nom de la course</span><input name="name" required maxLength={200} placeholder="Étape · sprint hommes" className={fieldClass} /></label>
        <label className="space-y-2"><span>Départ (heure locale du navigateur)</span><input name="starts_at" required type="datetime-local" className={fieldClass} /></label>
        <label className="space-y-2"><span>Spécialité</span><select value={discipline} className={fieldClass} onChange={(event) => {
          const next = event.target.value as Discipline;
          setDiscipline(next);
          if (next === "mixed_relay" || next === "single_mixed_relay") setCategory("mixed");
          else if (category === "mixed") setCategory("men");
        }}>{Object.entries(DISCIPLINES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <label className="space-y-2"><span>Catégorie</span><select value={category} className={fieldClass} onChange={(event) => setCategory(event.target.value as Category)}>
          {Object.entries(CATEGORIES).filter(([id]) => (id === "mixed") === (discipline === "mixed_relay" || discipline === "single_mixed_relay"))
            .map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select></label>
        <label className="space-y-2"><span>Saison du classement {DISCIPLINES[discipline]}</span><select key={season} name="ranking_season" className={fieldClass}>
          <option value={season}>{season} · classement actuel</option>
          <option value={previousSeason(season)}>{previousSeason(season)} · avant le premier résultat de la spécialité</option>
        </select></label>
        <div className="self-end text-sm text-slate-300">Saison du concours : {season}. {isRelay(discipline) ? "Cotes relais : 2 à 5 points." : "Cotes individuelles : 5 à 12 points."}</div>
        <label className="space-y-2 sm:col-span-2"><span>{isRelay(discipline) ? "Nations engagées" : "Liste des partants"}</span>
          <textarea name="entries" required rows={7} className={`${fieldClass} font-mono text-sm`} placeholder={"Identifiant IBU;Nom;FRA;1\nAutre identifiant;Autre nom;NOR;12\nTroisième identifiant;Troisième nom;SWE;"} />
          <span className="block text-sm text-slate-300">Une ligne par concurrent : identifiant;nom;nation;rang dans cette spécialité et cette catégorie. Rang vide = non classé. Pour les relais, utiliser la nation comme identifiant. Aucun classement général individuel.</span>
        </label>
        <button disabled={busy} className={`${buttonClass} sm:col-span-2`}>{busy ? "Traitement…" : "Créer le brouillon"}</button>
      </form>
      {message && <p role="status" className="mt-4 text-green-300">{message}</p>}
      {error && <p role="alert" className="mt-4 text-red-300">{error}</p>}
      <div className="mt-6 space-y-4">
        {races.map((race) => <div key={race.id} className="rounded-xl border border-[#62738A] p-4">
          <p className="font-bold">{race.name} · {DISCIPLINES[race.discipline]} · {CATEGORIES[race.category]}</p>
          {race.status === "draft" && <>
            <p className="my-2 text-sm text-slate-300">Vérification avant ouverture · classement {race.ranking_season}</p>
            <div className="mb-3 max-h-44 overflow-auto text-sm">{race.entries.map((entry) => <p key={entry.competitor_id}>
              {entry.name} · {entry.specialty_rank === null ? "non classé" : `rang ${entry.specialty_rank}`} → {biathlonOdds(entry.specialty_rank, race.discipline)} pts
            </p>)}</div>
            <button disabled={busy || Date.parse(race.starts_at) <= now} className={buttonClass} onClick={() => void run({ action: "open", raceId: race.id })}>Figer les cotes et ouvrir</button>
          </>}
          <div className="mt-3 flex flex-wrap gap-3">
            {(race.status === "open" || race.status === "official") && <button disabled={busy || Date.parse(race.starts_at) > now}
              className="rounded-lg border border-[#D8AA82] px-4 py-2 disabled:opacity-50" onClick={() => setResultRace(resultRace === race.id ? null : race.id)}>
              {race.status === "official" ? "Corriger le résultat" : "Saisir les résultats"}
            </button>}
            {race.status !== "cancelled" && <details><summary className="cursor-pointer py-2 text-sm text-red-200">Annuler cette course</summary>
              <p className="my-2 text-sm">La course sera neutralisée et retirée des totaux.</p>
              <button disabled={busy} className="rounded-lg border border-red-300 px-4 py-2 text-red-200" onClick={() => void run({ action: "cancel", raceId: race.id })}>Confirmer l’annulation</button>
            </details>}
          </div>
          {resultRace === race.id && <ResultForm key={`${race.id}:${race.status}`} race={race} busy={busy} run={run} />}
        </div>)}
      </div>
    </details>
  );
}
