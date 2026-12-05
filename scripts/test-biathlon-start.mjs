import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("Démarrage officiel : remise à zéro, historique intact et seuls les nouveaux points comptent", async () => {
  const db = new PGlite();
  const users = [1, 2, 3].map((id) => `00000000-0000-0000-0000-00000000000${id}`);
  try {
    await db.exec("create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key); create table profiles(id uuid primary key,pseudo text); create table push_subscriptions(user_id uuid,endpoint text primary key,subscription jsonb,enabled boolean default true);");
    for (const [index, user] of users.entries()) {
      await db.query("insert into auth.users values($1)", [user]);
      await db.query("insert into profiles values($1,$2)", [user, `Joueur ${index + 1}`]);
      await db.query("insert into push_subscriptions values($1,$2,'{}',true)", [user, `test-endpoint-${index}`]);
    }
    for (const file of ["biathlon.sql", "biathlon_ibu.sql", "biathlon_live_notifications.sql"]) {
      await db.exec(await readFile(new URL(`../supabase/${file}`, import.meta.url), "utf8"));
    }
    async function addRace(id, start, season, participants) {
      await db.query("insert into biathlon_races(id,name,season,discipline,category,starts_at,status,ranking_season,ibu_event_id) values($1,$1,$2,'sprint','men',$3,'official',$2,$1)", [id, season, start]);
      for (const [index, competitor] of ["A", "B", "C"].entries()) {
        await db.query("insert into biathlon_entries(race_id,competitor_id,name,odds,result_rank) values($1,$2,$2,$3,$4)", [id, competitor, [5, 8, 10][index], index + 1]);
      }
      for (const [index, user] of participants.entries()) {
        await db.query("insert into biathlon_predictions(race_id,user_id,picks) values($1,$2,$3)", [id, user, index === 1 ? ["C", "A", "B"] : ["A", "B", "C"]]);
      }
    }
    await addRace("test-race", "2026-11-29T12:00:00Z", "2026-2027", users);
    await addRace("previous-season", "2025-12-01T12:00:00Z", "2025-2026", [users[0]]);
    await db.exec("update biathlon_races set status='official' where id='test-race'");
    await db.query("insert into biathlon_push_outbox(user_id,endpoint,kind,reference,payload) values($1,'test-endpoint-0','race','test-race','{}')", [users[0]]);
    await db.exec("insert into biathlon_completed_events(event_id,season,name) values('test-race','2026-2027','Étape test')");
    await db.query("insert into biathlon_push_outbox(user_id,endpoint,kind,reference,payload) values($1,'test-endpoint-0','weekend','test-race','{}')", [users[0]]);
    const migration = await readFile(new URL("../supabase/biathlon_official_start.sql", import.meta.url), "utf8");
    await db.exec(migration); await db.exec(migration);
    let rows = (await db.query("select * from biathlon_ranking('2026-2027')")).rows;
    assert.equal(rows.length, 3);
    assert.ok(rows.every((row) => row.points === 0 && row.races === 0 && row.exact_positions === 0 && row.podium_hits === 0 && row.rank === 1));
    assert.ok((await db.query("select * from biathlon_ranking('2026-2027','sprint','men')")).rows.every((row) => row.points === 0));
    assert.equal((await db.query("select count(*)::integer n from biathlon_predictions")).rows[0].n, 4);
    assert.equal((await db.query("select status from biathlon_races where id='test-race'")).rows[0].status, "official");
    assert.equal((await db.query("select points from biathlon_ranking('2025-2026')")).rows[0].points, 46);
    assert.ok((await db.query("select status from biathlon_push_outbox")).rows.every((row) => row.status === "skipped"));

    await addRace("official-opening", "2026-12-04T10:25:00Z", "2026-2027", users.slice(0, 2));
    rows = (await db.query("select * from biathlon_ranking('2026-2027')")).rows;
    assert.deepEqual(rows.map((row) => row.points), [46, 23, 0]);
    assert.deepEqual(rows.map((row) => row.races), [1, 1, 0]);
    assert.deepEqual(rows.map((row) => row.rank), [1, 2, 3]);
    // Corriger une ancienne course ne doit jamais réintroduire ses points.
    await db.exec("update biathlon_entries set result_rank=3 where race_id='test-race' and competitor_id='A'");
    assert.deepEqual((await db.query("select points from biathlon_ranking('2026-2027')")).rows.map((row) => row.points), [46, 23, 0]);
    await db.exec("set role authenticated");
    await assert.rejects(db.query("update biathlon_scoring_periods set starts_at=now()"), /permission denied/);
    await db.exec("reset role");
  } finally { await db.close(); }
});
