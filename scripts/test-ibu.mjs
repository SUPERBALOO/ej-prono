import assert from "node:assert/strict";
import test from "node:test";
import { IbuClient, IbuError, findPublicIbuKey, ibuSeason, ibuSpecialty, isIbuOfficial, mixedSpecialtyRanks, normalizeIbuRows, specialtyRanks } from "../lib/ibu.ts";

const key = "00000000-1111-2222-3333-444444444444";
const staleKey = "99999999-1111-2222-3333-444444444444";
const row = (id, rank, extra = {}) => ({ IBUId: id, Name: id, Nat: id, Rank: rank, ...extra });

test("IBU : catégories et spécialités distinctes", () => {
  assert.equal(ibuSeason("2026-2027"), "2627");
  assert.throws(() => ibuSeason("2026-2028"));
  assert.deepEqual(ibuSpecialty({ catId: "SM", DisciplineId: "SP" }), { category: "men", discipline: "sprint" });
  assert.deepEqual(ibuSpecialty({ catId: "SW", DisciplineId: "SI" }), { category: "women", discipline: "individual" });
  assert.deepEqual(ibuSpecialty({ catId: "MX", DisciplineId: "SR" }), { category: "mixed", discipline: "single_mixed_relay" });
  assert.deepEqual(ibuSpecialty({ catId: "MX", DisciplineId: "RL" }), { category: "mixed", discipline: "mixed_relay" });
  assert.equal(ibuSpecialty({ catId: "JW", DisciplineId: "SP" }), null);
});

test("IBU : relais, conserver les équipes et exclure les lignes des relayeurs", () => {
  const rows = [row("BTNOR9", "1", { IsTeam: true, Nat: "NOR", WC: "90" }), row("ATHLETE", "1", { IsTeam: false, Nat: "NOR" }), row("FRA", "2", { IsTeam: true, WC: "75" })];
  assert.deepEqual(normalizeIbuRows(rows, "mixed_relay").map((item) => item.competitor_id), ["NOR", "FRA"]);
  assert.equal(normalizeIbuRows([row("FRA", "1", { IRM: "DSQ", WC: "90" })], "sprint")[0].rank, null);
  assert.equal(normalizeIbuRows([row("FRA", "1", { IRM: "DSQ", WC: "90" })], "sprint")[0].wc_points, 0);
  assert.throws(() => normalizeIbuRows([row("A", "1"), row("A", "2")], "sprint"));
});

test("IBU : IsResult ne suffit pas pour attribuer les points", () => {
  const competition = { RaceId: "RACE", ResultStatus: "UNOFFICIAL", ScheduleStatus: "FINISHED" };
  const results = { RaceId: "RACE", IsResult: true, IsStartList: false };
  assert.equal(isIbuOfficial(competition, results), false);
  assert.equal(isIbuOfficial({ ...competition, ResultStatus: "OFFICIAL" }, results), true);
  assert.equal(isIbuOfficial({ ...competition, ResultStatus: "OFFICIAL" }, { ...results, IsStartList: true }), false);
});

test("IBU : impossible d'utiliser le général ou une autre catégorie pour les cotes", () => {
  const cup = { CupId: "SPRINT", Level: 1, CatId: "SM", DisciplineId: "SP" };
  const standings = { CupId: "SPRINT", Rows: [row("A", "1"), row("B", "12")] };
  assert.equal(specialtyRanks(cup, standings, { discipline: "sprint", category: "men" }).get("B"), 12);
  assert.throws(() => specialtyRanks({ ...cup, DisciplineId: "TS" }, standings, { discipline: "sprint", category: "men" }));
  assert.throws(() => specialtyRanks(cup, standings, { discipline: "sprint", category: "women" }));
});

test("IBU : reconstruire deux classements mixtes sans les mélanger, avec ex æquo", () => {
  const races = [
    { discipline: "mixed_relay", results: [{ competitor_id: "NOR", wc_points: 90 }, { competitor_id: "FRA", wc_points: 75 }] },
    { discipline: "single_mixed_relay", results: [{ competitor_id: "FRA", wc_points: 90 }, { competitor_id: "NOR", wc_points: 75 }] },
    { discipline: "mixed_relay", results: [{ competitor_id: "NOR", wc_points: 75 }, { competitor_id: "FRA", wc_points: 90 }] },
  ];
  assert.deepEqual([...mixedSpecialtyRanks(races, "mixed_relay")], [["FRA", 1], ["NOR", 1]]);
  assert.deepEqual([...mixedSpecialtyRanks(races, "single_mixed_relay")], [["FRA", 1], ["NOR", 2]]);
});

test("IBU : découverte de clé publique, mémorisation et déduplication des appels", async () => {
  const seen = []; const saved = [];
  const client = new IbuClient({ onKey: async (value) => { saved.push(value); }, fetcher: async (url, options) => {
    seen.push(url);
    assert.equal(options.redirect, "error");
    if (url.endsWith(".com/")) return new Response('<script src="app~config.js"></script><script src="https://other.example/app~steal.js"></script>');
    if (url.endsWith("app~config.js")) return new Response(`window.ApiKey="${key}"`);
    assert.equal(options.headers.apikey, key);
    return Response.json([{ EventId: "EVENT" }]);
  } });
  assert.equal(findPublicIbuKey(`ApiKey='${key}'`), key);
  const result = await client.get("Events", { SeasonId: "2627" });
  assert.deepEqual(result, [{ EventId: "EVENT" }]);
  await client.get("Events", { SeasonId: "2627" });
  assert.equal(seen.length, 3);
  assert.deepEqual(saved, [key]);
  assert.equal(seen.some((url) => url.includes("other.example")), false);
});

test("IBU : un refus 401 renouvelle la clé et ne rejoue la requête qu'une fois", async () => {
  let calls = 0;
  const client = new IbuClient({ key: staleKey, fetcher: async (url, options) => {
    if (url.endsWith(".com/")) return new Response(`window.ApiKey="${key}"`);
    calls++;
    return options.headers.apikey === staleKey ? new Response(null, { status: 401 }) : Response.json([]);
  } });
  assert.deepEqual(await client.get("Cups", { SeasonId: "2627" }), []);
  assert.equal(calls, 2);
  const refused = new IbuClient({ key, fetcher: async (url) => url.endsWith(".com/") ? new Response(`ApiKey="${key}"`) : new Response(null, { status: 401 }) });
  await assert.rejects(refused.get("Cups", {}), (error) => error instanceof IbuError && error.status === 401);
});

test("IBU : 403, 429, changement de site et réponses illisibles signalés sans boucle", async () => {
  let calls = 0;
  const limited = new IbuClient({ key, fetcher: async () => { calls++; return new Response(null, { status: 429, headers: { "Retry-After": "3600" } }); } });
  await assert.rejects(limited.get("Events", {}), (error) => error.status === 429 && error.retryAfter === 3600);
  assert.equal(calls, 1);
  const blocked = new IbuClient({ key, fetcher: async () => new Response(null, { status: 403 }) });
  await assert.rejects(blocked.get("Events", {}), (error) => error.status === 403);
  const changed = new IbuClient({ fetcher: async () => new Response("<html>site différent</html>") });
  await assert.rejects(changed.get("Events", {}), /Clé publique IBU introuvable/);
  const malformed = new IbuClient({ key, fetcher: async () => new Response("not json") });
  await assert.rejects(malformed.get("Events", {}), /illisible/);
});
