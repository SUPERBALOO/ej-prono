"use client";

import { useState } from "react";
import { CATEGORIES, DISCIPLINES, biathlonRaceLabel, isRelay, scorePodium, type Prediction, type Race } from "@/lib/biathlon";
import BiathlonPredictionStats from "@/components/BiathlonPredictionStats";

type Props = {
  race: Race;
  prediction?: Prediction;
  now: number;
  saving: boolean;
  onSave: (raceId: string, picks: string[]) => Promise<void>;
  participants?: number;
};

export default function BiathlonRaceCard({ race, prediction, now, saving, onSave, participants }: Props) {
  const [picks, setPicks] = useState<string[]>(prediction?.picks ?? ["", "", ""]);
  const [error, setError] = useState("");
  const deadline = Math.min(Date.parse(race.starts_at), Date.parse(race.prediction_deadline ?? race.starts_at));
  const editable = race.status === "open" && deadline > now;
  const relay = isRelay(race.discipline);
  const orderedEntries = [...race.entries].sort((a, b) =>
    (a.specialty_rank ?? Infinity) - (b.specialty_rank ?? Infinity) || a.name.localeCompare(b.name, "fr"));
  const details = race.status === "official" && prediction ? scorePodium(prediction.picks, race.entries) : null;
  const status = race.status === "draft" && race.ibu_race_id ? "En attente des partants" : biathlonRaceLabel(race, now);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    try { await onSave(race.id, picks); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Enregistrement impossible."); }
  }

  return (
    <article className="min-w-0 w-full rounded-2xl border border-[#42536A] bg-[#2F3F54] p-4 [overflow-wrap:anywhere] sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-48">
          <p className="text-sm text-[#E5C4A8]">{DISCIPLINES[race.discipline]} · {CATEGORIES[race.category]}</p>
          <h3 className="mt-1 text-xl font-bold">{race.name}</h3>
          <p className="mt-2 text-sm text-slate-300">
            <time dateTime={race.starts_at}>{new Date(race.starts_at).toLocaleString("fr-FR", {
              timeZone: "Europe/Paris", dateStyle: "medium", timeStyle: "short",
            })}</time> · heure de Paris
          </p>
        </div>
        <span className="rounded-full bg-[#1E3047] px-3 py-1 text-xs font-semibold">{status}</span>
      </div>
      {race.status === "draft" ? <p className="mt-4 text-sm text-slate-300">
        Les pronostics ouvriront automatiquement dès que la liste des partants sera disponible. Les cotes seront calculées à l’ouverture.
      </p> : <p className="mt-4 text-sm text-slate-300">
        Cotes figées à l’ouverture · classement {DISCIPLINES[race.discipline].toLowerCase()} {race.ranking_season}
        {race.ranking_season !== race.season ? " (saison précédente)" : ""}
      </p>}
      {race.prediction_deadline && race.prediction_deadline !== race.starts_at && <p className="mt-2 text-sm text-amber-200">
        Horaire modifié : la fermeture des pronostics reste au plus tard à {new Date(race.prediction_deadline).toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "short" })} (Paris).
      </p>}

      {race.status !== "draft" && race.status !== "cancelled" && (
        <form onSubmit={submit} className="mt-5 min-w-0 w-full space-y-3">
          <fieldset disabled={!editable || saving} className="min-w-0 w-full space-y-3 disabled:opacity-80">
            <legend className="sr-only">Podium pronostiqué pour {race.name}</legend>
            {picks.map((pick, index) => (
              <label key={index} className={`grid min-w-0 w-full items-center gap-2 sm:gap-3 ${details ? "grid-cols-[1.25rem_minmax(0,1fr)_2.5rem]" : "grid-cols-[1.25rem_minmax(0,1fr)]"}`}>
                <span className="font-bold text-[#E5C4A8]">{index + 1}.</span>
                <select
                  aria-label={`${index + 1}${index === 0 ? "er" : "e"} du podium de ${race.name}`}
                  required value={pick}
                  onChange={(event) => setPicks(picks.map((id, i) => i === index ? event.target.value : id))}
                  className="min-w-0 w-full max-w-full truncate rounded-lg border border-[#62738A] bg-[#1E3047] px-2 py-3 text-sm text-white sm:px-3 sm:text-base"
                >
                  <option value="">{relay ? "Choisir une nation" : "Choisir un biathlète"}</option>
                  {orderedEntries.map((entry) => (
                    <option key={entry.competitor_id} value={entry.competitor_id} disabled={picks.some((id, i) => id === entry.competitor_id && i !== index)}>
                      {entry.name} {entry.nation ? `(${entry.nation})` : ""} · {entry.odds} pts · {entry.specialty_rank === null ? "non classé" : `n° ${entry.specialty_rank}`}
                    </option>
                  ))}
                </select>
                {details && <span aria-label={`${details[index].points} points pour ce choix`} className="text-right font-bold tabular-nums text-[#E5C4A8]">+{details[index].points}</span>}
              </label>
            ))}
          </fieldset>
          {editable && <button disabled={saving || picks.some((pick) => !pick) || new Set(picks).size !== 3}
            className="w-full rounded-lg bg-[#D8AA82] p-3 font-bold text-[#172536] hover:bg-[#E5BC99] disabled:opacity-50">
            {saving ? "Enregistrement…" : prediction ? "Modifier mon podium" : "Enregistrer mon podium"}
          </button>}
          {prediction && <p className="text-sm text-slate-300">Podium enregistré{editable ? " · modifiable jusqu’au départ." : "."}</p>}
          {!prediction && !editable && <p className="text-sm text-slate-300">Aucun pronostic enregistré pour cette course.</p>}
          {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        </form>
      )}

      {race.status === "cancelled" && <p className="mt-4 text-slate-300">Course neutralisée : aucun point attribué.</p>}
      {race.status === "official" && (
        <div className="mt-5 border-t border-[#62738A] pt-4">
          <p className="text-sm font-semibold text-slate-300">Podium officiel</p>
          <ol className="mt-2 space-y-1 text-sm">
            {race.entries.filter((entry) => entry.result_rank !== null && entry.result_rank <= 3)
              .sort((a, b) => a.result_rank! - b.result_rank!)
              .map((entry) => <li key={entry.competitor_id}>{entry.result_rank}. {entry.name}</li>)}
          </ol>
          {details && <p className="mt-3 text-xl font-bold text-[#E5C4A8]">{details.reduce((total, detail) => total + detail.points, 0)} points gagnés</p>}
        </div>
      )}
      {race.status !== "draft" && <BiathlonPredictionStats raceId={race.id} closed={deadline <= now} participants={participants} />}
    </article>
  );
}
