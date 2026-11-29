import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { biathlonOdds, previousSeason, scorePodium, seasonAt, validateRaceInput } from "../lib/biathlon.ts";

const migration = await readFile(new URL("../supabase/biathlon.sql", import.meta.url), "utf8");
const ibuMigration = await readFile(new URL("../supabase/biathlon_ibu.sql", import.meta.url), "utf8");
const userA = "00000000-0000-0000-0000-000000000001";
const userB = "00000000-0000-0000-0000-000000000002";
const season = "2026-2027";
const entries = [
  { competitor_id: "A", name: "Athlète A", nation: "FRA", specialty_rank: 2 },
  { competitor_id: "B", name: "Athlète B", nation: "NOR", specialty_rank: 15 },
  { competitor_id: "C", name: "Athlète C", nation: "SWE", specialty_rank: 32 },
  { competitor_id: "D", name: "Athlète D", nation: "GER", specialty_rank: null },
];
function race(id, overrides = {}) {
  return { id, name: id, season, discipline: "sprint", category: "men", ranking_season: season,
    starts_at: new Date(Date.now() + 3_600_000).toISOString(), entries, ...overrides };
}

test("Biathlon : barème et validation", async (t) => {
  await t.test("saisons et bascule au mois de juillet", () => {
    assert.equal(seasonAt(new Date("2026-03-01Z")), "2025-2026");
    assert.equal(seasonAt(new Date("2026-11-29Z")), season);
    assert.equal(previousSeason(season), "2025-2026");
  });
  await t.test("un choix exact double la cote ; abandon et hors podium valent zéro", () => {
    const resultEntries = entries.map((entry, i) => ({ ...entry, odds: biathlonOdds(entry.specialty_rank, "sprint"), result_rank: [1, 3, 7, null][i] }));
    assert.deepEqual(scorePodium(["A", "B", "C"], resultEntries).map((x) => x.points), [10, 8, 0]);
    assert.deepEqual(scorePodium(["D", "A", "B"], resultEntries).map((x) => x.points), [0, 5, 16]);
    assert.throws(() => scorePodium(["A", "A", "B"], resultEntries));
    assert.throws(() => scorePodium(["A", "B", "X"], resultEntries));
  });
  await t.test("validations de saison, spécialité, catégorie, rang et concurrents", () => {
    assert.equal(validateRaceInput(race("valid")).name, "valid");
    for (const changes of [
      { season: "2026-2028" }, { discipline: "overall" }, { category: "mixed" },
      { discipline: "mixed_relay", category: "men" }, { starts_at: "invalid" },
      { starts_at: "2020-01-01" }, { ranking_season: "2024-2025" }, { entries: entries.slice(0, 2) },
      { entries: [entries[0], entries[0], entries[1]] },
      { entries: entries.map((e) => ({ ...e, specialty_rank: 0 })) },
    ]) assert.throws(() => validateRaceInput(race("invalid", changes)));
    for (const rank of [0, -1, 1.5, NaN, Infinity, undefined]) assert.throws(() => biathlonOdds(rank, "sprint"));
  });
});

test("Biathlon : migration et flux complet dans PostgreSQL", async (t) => {
  const db = new PGlite();
  const query = (sql, args = []) => db.query(sql, args);
  const create = (value) => query("select biathlon_create_race($1::jsonb)", [JSON.stringify(value)]);
  const open = (id) => query("select biathlon_open_race($1)", [id]);
  const save = (id, user, picks) => query("select biathlon_save_prediction($1,$2::uuid,$3::text[])", [id, user, picks]);
  const settle = (id, ranks) => query("select biathlon_settle_race($1,$2::jsonb)", [id, JSON.stringify(entries.map((e, i) => ({ competitor_id: e.competitor_id, rank: ranks[i] })))]);
  const ranking = async (discipline = null, category = null) => (await query("select * from biathlon_ranking($1,$2,$3)", [season, discipline, category])).rows;
  const started = (id) => query("update biathlon_races set starts_at=now()-interval '1 hour' where id=$1", [id]);
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create table auth.users(id uuid primary key);
      create table public.profiles(id uuid primary key, pseudo text);
      insert into auth.users values ('${userA}'),('${userB}');
      insert into profiles values ('${userA}','Alice'),('${userB}','Bob');
      grant select on public.profiles to service_role;
    `);
    await t.test("la migration est exécutable et peut être rejouée", async () => {
      await db.exec(migration);
      await db.exec(migration);
      await db.exec(ibuMigration);
      await db.exec(ibuMigration);
    });
    await t.test("parité des paliers entre TypeScript et PostgreSQL", async () => {
      for (const discipline of ["sprint", "pursuit", "individual", "mass_start", "relay", "mixed_relay", "single_mixed_relay"]) {
        for (const rank of [null, 1, 3, 4, 6, 7, 10, 11, 20, 21, 40, 41, 100]) {
          const { rows } = await query("select biathlon_odds($1::integer,$2) as odds", [rank, discipline]);
          assert.equal(rows[0].odds, biathlonOdds(rank, discipline));
        }
      }
    });
    await t.test("un import invalide ne laisse pas de course partielle", async () => {
      await assert.rejects(create(race("broken", { entries: [entries[0], entries[0], entries[1]] })));
      assert.equal((await query("select * from biathlon_races where id='broken'")).rows.length, 0);
    });
    await t.test("les cotes sont propres à la spécialité et figées à l’ouverture", async () => {
      await create(race("sprint"));
      await assert.rejects(save("sprint", userA, ["A", "B", "C"]), /fermés/);
      await open("sprint");
      await assert.rejects(open("sprint"), /brouillon/);
      await create(race("mass", { discipline: "mass_start", entries: entries.map((e) => ({ ...e, specialty_rank: 25 })) }));
      await open("mass");
      const { rows } = await query("select race_id,odds from biathlon_entries where competitor_id='A' order by race_id");
      assert.deepEqual(rows, [{ race_id: "mass", odds: 10 }, { race_id: "sprint", odds: 5 }]);
      await create(race("relay", { discipline: "relay" }));
      await open("relay");
      assert.equal((await query("select max(odds) as odds from biathlon_entries where race_id='relay'")).rows[0].odds, 5);
    });
    await t.test("trois choix distincts, partants uniquement, mise à jour sans doublon", async () => {
      await assert.rejects(save("sprint", userA, ["A", "A", "C"]), /distincts/);
      await assert.rejects(save("sprint", userA, ["A", "B"]), /distincts/);
      await assert.rejects(save("sprint", userA, ["A", "B", "X"]), /absent/);
      await save("sprint", userA, ["A", "B", "D"]);
      await save("sprint", userA, ["A", "B", "C"]);
      await save("sprint", userB, ["D", "A", "B"]);
      assert.equal((await query("select count(*)::integer n from biathlon_predictions where race_id='sprint'")).rows[0].n, 2);
      await assert.rejects(settle("sprint", [1, 3, 2, null]), /pas encore/);
      await started("sprint");
      await assert.rejects(save("sprint", userA, ["C", "B", "A"]), /fermés/);
      assert.equal((await ranking())[0].points, 0);
    });
    await t.test("résultats incomplets rejetés, calcul officiel et correction sans cumul", async () => {
      await assert.rejects(query("select biathlon_settle_race('sprint',$1::jsonb)", [JSON.stringify([{ competitor_id: "A", rank: 1 }])]), /chaque concurrent/);
      await assert.rejects(settle("sprint", [1, 4, 5, null]), /podium/);
      await settle("sprint", [1, 3, 2, null]);
      let rows = await ranking("sprint");
      assert.equal(rows.find((row) => row.user_id === userA).points, 28);
      assert.equal(rows.find((row) => row.user_id === userB).points, 21);
      await settle("sprint", [2, 1, 3, null]);
      rows = await ranking("sprint");
      assert.equal(rows.find((row) => row.user_id === userA).points, 33);
      assert.equal(rows.find((row) => row.user_id === userB).points, 18);
      const direct = scorePodium(["A", "B", "C"], entries.map((e, i) => ({ ...e, odds: biathlonOdds(e.specialty_rank, "sprint"), result_rank: [2, 1, 3, null][i] })));
      assert.equal(rows.find((row) => row.user_id === userA).points, direct.reduce((sum, row) => sum + row.points, 0));
    });
    await t.test("première course : repli sur la saison précédente, puis classement actuel obligatoire", async () => {
      await create(race("fallback", { discipline: "individual", ranking_season: previousSeason(season) }));
      await open("fallback");
      await create(race("stale", { ranking_season: previousSeason(season) }));
      await assert.rejects(open("stale"), /classement actuel/);
    });
    await t.test("addition au général, spécialités et catégories distinctes", async () => {
      await save("mass", userA, ["A", "B", "C"]);
      await save("mass", userB, ["A", "B", "C"]);
      await started("mass");
      await settle("mass", [1, 2, 3, null]);
      assert.equal((await ranking()).find((row) => row.user_id === userA).points, 93);
      assert.equal((await ranking("mass_start"))[0].points, 60);
      assert.deepEqual((await ranking("mass_start")).map((row) => row.rank), [1, 1]);
      assert.equal((await ranking(null, "women")).length, 0);
    });
    await t.test("ex æquo sur le podium et annulation neutralisent correctement les points", async () => {
      await settle("mass", [1, 1, 3, null]);
      assert.equal((await ranking("mass_start")).find((row) => row.user_id === userA).points, 50);
      await query("select biathlon_cancel_race('sprint')");
      assert.equal((await ranking()).find((row) => row.user_id === userA).points, 50);
      assert.equal((await ranking()).find((row) => row.user_id === userA).races, 1);
      await assert.rejects(settle("sprint", [1, 2, 3, null]), /pas encore/);
    });
    await t.test("aucun client anonyme ou connecté ne peut lire les autres pronostics ni appeler les RPC", async () => {
      for (const role of ["anon", "authenticated"]) {
        await db.exec(`set role ${role}`);
        try {
          await assert.rejects(query("select * from biathlon_predictions"), /permission denied/);
          await assert.rejects(save("mass", userA, ["A", "B", "C"]), /permission denied/);
          await assert.rejects(open("stale"), /permission denied/);
          await assert.rejects(query("select * from biathlon_ranking('2026-2027')"), /permission denied/);
        } finally { await db.exec("reset role"); }
      }
      await db.exec("set role service_role");
      try { assert.equal((await ranking()).length, 2); }
      finally { await db.exec("reset role"); }
    });
    await t.test("IBU : verrou partagé entre instances et import sans ouverture rétroactive", async () => {
      const token = "00000000-0000-0000-0000-000000000010";
      assert.equal((await query("select biathlon_ibu_claim($1) acquired", [token])).rows[0].acquired, true);
      assert.equal((await query("select biathlon_ibu_claim($1) acquired", [userA])).rows[0].acquired, false);
      const external = "BT2627SWRLCP99SMSP";
      const input = race(`ibu:${external}`);
      const ingest = async (value, results = null, hash = null) => (await query("select biathlon_ibu_import($1::jsonb,$2,$3::jsonb,$4,false,$5::uuid) result", [JSON.stringify(value), external, results === null ? null : JSON.stringify(results), hash, token])).rows[0].result;
      assert.equal(await ingest({ ...input, starts_at: "2020-01-01Z" }), "ignored");
      assert.equal(await ingest({ ...input, entries: [] }), "draft");
      assert.equal(await ingest(input), "opened");
      await save(input.id, userA, ["A", "B", "C"]);
      const changed = { ...input, starts_at: new Date(Date.parse(input.starts_at) + 3600_000).toISOString(), entries: entries.map((e) => ({ ...e, specialty_rank: 100 })) };
      assert.equal(await ingest(changed), "unchanged");
      assert.equal((await query("select odds from biathlon_entries where race_id=$1 and competitor_id='A'", [input.id])).rows[0].odds, 5);
      assert.equal(new Date((await query("select prediction_deadline from biathlon_races where id=$1", [input.id])).rows[0].prediction_deadline).toISOString(), input.starts_at);
      await query("update biathlon_races set prediction_deadline=now()-interval '1 second' where id=$1", [input.id]);
      await ingest(changed);
      await assert.rejects(save(input.id, userA, ["C", "B", "A"]), /fermés/);
      const pastInput = { ...input, starts_at: new Date(Date.now() - 3600_000).toISOString() };
      const results = entries.map((entry, i) => ({ ...entry, rank: i < 3 ? i + 1 : null }));
      assert.equal(await ingest(pastInput, results, "official-v1"), "settled");
      assert.equal(await ingest(pastInput, results, "official-v1"), "unchanged");
      await assert.rejects(ingest(pastInput, results.map((e) => ({ ...e, rank: null })), "broken"), /podium/);
      assert.equal((await query("select result_rank from biathlon_entries where race_id=$1 and competitor_id='A'", [input.id])).rows[0].result_rank, 1);
      assert.equal(await ingest(pastInput, results.map((e, i) => ({ ...e, rank: [2, 1, 3, null][i] })), "official-v2"), "settled");
      assert.equal((await query("select result_rank from biathlon_entries where race_id=$1 and competitor_id='A'", [input.id])).rows[0].result_rank, 2);
    });
    await t.test("IBU : clé et cache inaccessibles aux clients connectés", async () => {
      await db.exec("set role authenticated");
      try {
        await assert.rejects(query("select public_key from biathlon_ibu_state"), /permission denied/);
        await assert.rejects(query("select * from biathlon_ibu_cache"), /permission denied/);
        await assert.rejects(query("select biathlon_ibu_claim($1)", [userA]), /permission denied/);
      } finally { await db.exec("reset role"); }
    });
  } finally { await db.close(); }
});
