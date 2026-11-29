// Diagnostic en lecture seule : aucune clé affichée ou écrite sur disque.
import { IbuClient, ibuSeason, ibuSpecialty, normalizeIbuRows } from "../lib/ibu.ts";

const year = new Date().getUTCFullYear() - (new Date().getUTCMonth() < 6 ? 1 : 0);
const season = process.argv[2] || `${year}-${year + 1}`;
const client = new IbuClient({ key: process.env.IBU_API_KEY });
try {
  const events = await client.get("Events", { SeasonId: ibuSeason(season), Level: "1" });
  const cups = await client.get("Cups", { SeasonId: ibuSeason(season) });
  const event = events.find((item) => Date.parse(item.EndDate) > Date.now()) ?? events.at(-1);
  const competitions = event ? await client.get("Competitions", { EventId: event.EventId }) : [];
  const competition = competitions.find((item) => item.ResultStatus === "START_LIST") ?? competitions[0];
  const results = competition ? await client.get("Results", { RaceId: competition.RaceId }) : null;
  const specialty = competition && ibuSpecialty(competition);
  console.log(JSON.stringify({
    status: "ok", season, publicKeyRefreshed: client.keyRefreshed, events: events.length,
    specialtyCups: cups.filter((cup) => cup.Level === 1).length,
    event: event?.ShortDescription, race: competition?.RaceId,
    competitors: results && specialty ? normalizeIbuRows(results.Results, specialty.discipline).length : 0,
    isStartList: results?.IsStartList, isResult: results?.IsResult,
  }, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : "Diagnostic IBU impossible.");
  process.exitCode = 1;
}
