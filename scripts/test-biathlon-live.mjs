import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { biathlonRaceLabel } from "../lib/biathlon.ts";
import { database, loadApplicationModule } from "./helpers/biathlon-test-db.mjs";

const { sendBiathlonNotifications } = await loadApplicationModule("biathlonNotifications");

test("États de course : source IBU, report, attente officielle et données absentes", () => {
  const now = Date.now();
  const race = { status: "open", starts_at: new Date(now - 1000).toISOString() };
  assert.equal(biathlonRaceLabel({ ...race, ibu_is_live: true }, now), "Course en cours");
  assert.equal(biathlonRaceLabel({ ...race, ibu_schedule_status: "FINISHED" }, now), "En attente du résultat officiel");
  assert.equal(biathlonRaceLabel({ ...race, ibu_result_status: "UNOFFICIAL" }, now), "En attente du résultat officiel");
  assert.match(biathlonRaceLabel(race, now), /informations IBU/);
  assert.equal(biathlonRaceLabel({ ...race, starts_at: new Date(now + 1000).toISOString(), prediction_deadline: new Date(now - 1000).toISOString() }, now), "Pronostics fermés · départ reporté");
  assert.equal(biathlonRaceLabel({ ...race, status: "official" }, now), "Résultat officiel");
});

test("Participants, confidentialité, notifications personnelles et bilan sans doublons", async (t) => {
  const pg = new PGlite();
  const db = database(pg);
  const users = [1, 2, 3].map((id) => `00000000-0000-0000-0000-00000000000${id}`);
  const query = (sql, values = []) => pg.query(sql, values);
  const entries = ["A", "B", "C"].map((id, index) => ({ competitor_id: id, name: id, nation: "FRA", specialty_rank: [1, 15, 32][index] }));
  const arrival = (ranks) => JSON.stringify(entries.map((entry, index) => ({ competitor_id: entry.competitor_id, rank: ranks[index] })));
  async function create(id) {
    const race = { id, name: "Sprint test", season: "2026-2027", discipline: "sprint", category: "men", ranking_season: "2026-2027", starts_at: new Date(Date.now() + 3600_000).toISOString(), entries };
    await query("select biathlon_create_race($1)", [JSON.stringify(race)]);
    await query("select biathlon_open_race($1)", [id]);
    await query("select biathlon_update_ibu_status($1,'STAGE','SCHEDULED','START_LIST',false)", [id]);
    await query("select biathlon_save_prediction($1,$2,$3)", [id, users[0], ["A", "B", "C"]]);
    await query("select biathlon_save_prediction($1,$2,$3)", [id, users[1], ["C", "A", "B"]]);
  }
  try {
    await pg.exec("create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key); create table profiles(id uuid primary key,pseudo text); create table push_subscriptions(user_id uuid,endpoint text primary key,subscription jsonb,enabled boolean default true,updated_at timestamptz default now());");
    for (const [index, user] of users.entries()) {
      await query("insert into auth.users values($1)", [user]);
      await query("insert into profiles values($1,$2)", [user, `Joueur ${index}`]);
      await query("insert into push_subscriptions(user_id,endpoint,subscription) values($1,$2,$3)", [user, `endpoint-${index}`, JSON.stringify({ endpoint: `endpoint-${index}` })]);
    }
    await query("insert into push_subscriptions(user_id,endpoint,subscription) values($1,'expired',$2)", [users[0], JSON.stringify({ endpoint: "expired" })]);
    for (const file of ["biathlon.sql", "biathlon_ibu.sql", "biathlon_live_notifications.sql", "biathlon_live_notifications.sql"]) {
      await pg.exec(await readFile(new URL(`../supabase/${file}`, import.meta.url), "utf8"));
    }
    await query("insert into biathlon_notification_preferences values($1,false,true)", [users[1]]);
    await create("race-one"); await create("race-two");

    await t.test("deux participants réels, aucun détail avant fermeture", async () => {
      const counts = (await query("select biathlon_participation('2026-2027') stats")).rows[0].stats;
      assert.equal(counts.total, 2); assert.equal(counts.races["race-one"], 2);
      const before = (await query("select biathlon_prediction_stats('race-one') stats")).rows[0].stats;
      assert.equal(before.visible, false); assert.deepEqual(before.choices, []);
      await pg.exec("update biathlon_races set starts_at=now()-interval '1 hour' where id='race-one'");
      const after = (await query("select biathlon_prediction_stats('race-one') stats")).rows[0].stats;
      assert.equal(after.visible, true);
      assert.deepEqual(after.choices.find((row) => row.competitor_id === "A"), { competitor_id: "A", name: "A", first: 1, second: 1, third: 0, total: 2 });
    });

    await t.test("résultat et correction : seulement les parieurs abonnés et points à jour avant envoi", async () => {
      await query("select biathlon_settle_race('race-one',$1)", [arrival([1, 3, 2])]);
      let rows = (await query("select * from biathlon_push_outbox")).rows;
      assert.equal(rows.length, 2); assert.ok(rows.every((row) => row.user_id === users[0]));
      assert.match(rows[0].payload.body, /28 points/);
      await query("select biathlon_settle_race('race-one',$1)", [arrival([2, 1, 3])]);
      rows = (await query("select * from biathlon_push_outbox")).rows;
      assert.equal(rows.length, 2); assert.match(rows[0].payload.body, /33 points/);
    });

    await t.test("service push indisponible puis reprise et abonnement expiré", async () => {
      let accepted = 0;
      const first = await sendBiathlonNotifications(db, async (subscription) => {
        throw Object.assign(new Error("test"), { statusCode: subscription.endpoint === "expired" ? 410 : 503 });
      });
      assert.equal(first.failed, 1); assert.equal(first.skipped, 1);
      assert.equal((await query("select enabled from push_subscriptions where endpoint='expired'")).rows[0].enabled, false);
      await pg.exec("update biathlon_push_outbox set available_at=now()-interval '1 second' where status='pending'");
      const resumed = await sendBiathlonNotifications(db, async (_, payload) => { accepted++; assert.match(JSON.parse(payload).body, /33 points/); });
      assert.equal(resumed.sent, 1); assert.equal(accepted, 1);
      await sendBiathlonNotifications(db, async () => { accepted++; }); assert.equal(accepted, 1);
      await query("select biathlon_settle_race('race-one',$1)", [arrival([1, 2, 3])]);
      assert.equal((await query("select count(*)::integer count from biathlon_push_outbox")).rows[0].count, 2);
    });

    await t.test("bilan après la dernière course seulement, une fois par étape et par joueur", async () => {
      const last = new Date(Date.now() - 60000).toISOString();
      assert.equal((await query("select biathlon_complete_event('STAGE','Étape test','2026-2027',$1) done", [last])).rows[0].done, false);
      await query("select biathlon_cancel_race('race-two')");
      assert.equal((await query("select biathlon_complete_event('STAGE','Étape test','2026-2027',$1) done", [last])).rows[0].done, true);
      assert.equal((await query("select biathlon_complete_event('STAGE','Étape test','2026-2027',$1) done", [last])).rows[0].done, false);
      const rows = (await query("select * from biathlon_push_outbox where kind='weekend'")).rows;
      assert.equal(rows.length, 2); assert.ok(rows.every((row) => row.user_id !== users[2]));
      const ranking = (await query("select * from biathlon_ranking('2026-2027')")).rows;
      for (const row of rows) {
        const rank = ranking.find((player) => player.user_id === row.user_id);
        assert.ok(row.payload.body.includes(`${rank.points} points`));
      }
      // Une désactivation après mise en file est encore respectée au moment de l'envoi.
      await query("update biathlon_notification_preferences set weekend_enabled=false where user_id=$1", [users[1]]);
      const result = await sendBiathlonNotifications(db, async () => {});
      assert.equal(result.sent, 1); assert.equal(result.skipped, 1);
    });

    await t.test("files, préférences et RPC restent inaccessibles depuis un client direct", async () => {
      await pg.exec("set role authenticated");
      try {
        await assert.rejects(query("select * from biathlon_push_outbox"), /permission denied/);
        await assert.rejects(query("select biathlon_prediction_stats('race-one')"), /permission denied/);
      } finally { await pg.exec("reset role"); }
    });
  } finally { await pg.close(); }
});
