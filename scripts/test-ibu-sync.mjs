import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

// Exécuter le même orchestrateur que Next, en résolvant les alias TypeScript du projet.
import { database, loadApplicationModule } from "./helpers/biathlon-test-db.mjs";
const { syncIbu } = await loadApplicationModule("syncIbu");

test("Synchronisation IBU : API -> import SQL -> points -> blocage -> reprise", async () => {
  const pg = new PGlite();
  const db = database(pg);
  const user = "00000000-0000-0000-0000-000000000001";
  const key = "00000000-1111-2222-3333-444444444444";
  const raceId = "BT2627SWRLCP01SMSP";
  const event = { EventId: "BT2627SWRLCP01", SeasonId: "2627", ShortDescription: "Étape de test", StartDate: new Date(Date.now() - 86400_000).toISOString(), EndDate: new Date(Date.now() + 86400_000).toISOString() };
  let competition = { RaceId: raceId, StartTime: new Date(Date.now() + 3600_000).toISOString(), catId: "SM", DisciplineId: "SP", Description: "Sprint", ScheduleStatus: "SCHEDULED", ResultStatus: "START_LIST", StatusId: 3 };
  const athletes = ["A", "B", "C"].map((id) => ({ IBUId: id, Name: `Athlète ${id}`, Nat: "FRA", Rank: null, IsTeam: false, WC: null }));
  let resultRows = athletes;
  let blocked = false;
  const fetcher = async (url, options) => {
    if (blocked) return new Response(null, { status: 403 });
    if (url.endsWith(".com/")) return new Response(`window.ApiKey="${key}"`);
    assert.equal(options.headers.apikey, key);
    const parsed = new URL(url);
    const endpoint = parsed.pathname.split("/").at(-1);
    const previous = parsed.searchParams.get("SeasonId") === "2526";
    if (endpoint === "Events") return Response.json([event]);
    if (endpoint === "Competitions") return Response.json([competition]);
    if (endpoint === "Cups") return Response.json([{ CupId: previous ? "SPRINT_PREVIOUS" : "SPRINT", Level: 1, CatId: "SM", DisciplineId: "SP", Status: "SCHEDULED" }]);
    if (endpoint === "CupResults") return Response.json({ CupId: parsed.searchParams.get("CupId"), Rows: parsed.searchParams.get("CupId") === "SPRINT_PREVIOUS" ? athletes.map((row, i) => ({ ...row, Rank: ["2", "15", "32"][i] })) : [] });
    if (endpoint === "Results") return Response.json({ RaceId: raceId, Competition: competition, IsStartList: competition.ResultStatus === "START_LIST", IsResult: competition.ResultStatus === "OFFICIAL", Results: resultRows });
    throw new Error(`Appel inattendu : ${endpoint}`);
  };
  async function expireCache() {
    await pg.exec("update biathlon_ibu_cache set fetched_at=now()-interval '10 days'; update biathlon_ibu_state set last_attempt=now()-interval '5 minutes',retry_at=null");
  }
  try {
    await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key); create table profiles(id uuid primary key,pseudo text);
      insert into auth.users values('${user}'); insert into profiles values('${user}','Joueur');`);
    await pg.exec(await readFile(new URL("../supabase/biathlon.sql", import.meta.url), "utf8"));
    await pg.exec(await readFile(new URL("../supabase/biathlon_ibu.sql", import.meta.url), "utf8"));
    await pg.exec("create table push_subscriptions(user_id uuid,endpoint text primary key,subscription jsonb,enabled boolean default true,updated_at timestamptz default now())");
    await pg.exec(await readFile(new URL("../supabase/biathlon_live_notifications.sql", import.meta.url), "utf8"));
    const initial = await syncIbu(db, "2026-2027", fetcher);
    assert.equal(initial.opened, 1);
    const imported = (await pg.query("select * from biathlon_races")).rows[0];
    assert.equal(imported.ranking_season, "2025-2026");
    assert.equal(imported.status, "open");
    assert.deepEqual((await pg.query("select odds from biathlon_entries order by competitor_id")).rows.map((row) => row.odds), [5, 8, 10]);
    await pg.query("select biathlon_save_prediction($1,$2,$3)", [imported.id, user, ["A", "B", "C"]]);
    assert.equal((await syncIbu(db, "2026-2027", fetcher)).skipped, true);

    await expireCache();
    competition = { ...competition, StartTime: new Date(Date.now() - 3600_000).toISOString(), ResultStatus: "OFFICIAL", ScheduleStatus: "FINISHED", StatusId: 11 };
    resultRows = athletes.map((row, i) => ({ ...row, Rank: ["1", "3", "2"][i], WC: ["90", "65", "75"][i] }));
    assert.equal((await syncIbu(db, "2026-2027", fetcher)).settled, 1);
    assert.equal((await pg.query("select points from biathlon_ranking('2026-2027')")).rows[0].points, 28);

    await expireCache(); blocked = true;
    await assert.rejects(syncIbu(db, "2026-2027", fetcher), /403/);
    const health = (await pg.query("select status,last_success,consecutive_failures from biathlon_ibu_state")).rows[0];
    assert.equal(health.status, "error"); assert.equal(health.consecutive_failures, 1); assert.ok(health.last_success);
    assert.equal((await pg.query("select points from biathlon_ranking('2026-2027')")).rows[0].points, 28);
    assert.equal((await syncIbu(db, "2026-2027", fetcher)).skipped, true);

    await expireCache(); blocked = false;
    resultRows = athletes.map((row, i) => ({ ...row, Rank: ["2", "1", "3"][i], WC: ["75", "90", "65"][i] }));
    assert.equal((await syncIbu(db, "2026-2027", fetcher)).settled, 1);
    assert.equal((await pg.query("select points from biathlon_ranking('2026-2027')")).rows[0].points, 33);
    assert.deepEqual((await pg.query("select odds from biathlon_entries order by competitor_id")).rows.map((row) => row.odds), [5, 8, 10]);
    assert.equal((await pg.query("select consecutive_failures from biathlon_ibu_state")).rows[0].consecutive_failures, 0);
  } finally { await pg.close(); }
});
