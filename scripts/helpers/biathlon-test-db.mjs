import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import ts from "typescript";
import * as biathlon from "../../lib/biathlon.ts";
import * as ibu from "../../lib/ibu.ts";

const require = createRequire(import.meta.url);
export async function loadApplicationModule(name) {
  const source = await readFile(new URL(`../../lib/${name}.ts`, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const module = { exports: {} };
  new Function("require", "module", "exports", compiled)((id) => id === "@/lib/biathlon" ? biathlon : id === "@/lib/ibu" ? ibu : require(id), module, module.exports);
  return module.exports;
}

export function database(pg) {
  const quote = (name) => { assert.match(name, /^[a-z_]+$/); return `"${name}"`; };
  const value = (item) => item && typeof item === "object" ? JSON.stringify(item) : item;
  return {
    async rpc(name, args) {
      const signatures = {
        biathlon_ibu_claim: ["p_token"],
        biathlon_ibu_import: ["p_race", "p_external_id", "p_results", "p_hash", "p_cancelled", "p_token"],
        biathlon_update_ibu_status: ["p_race_id", "p_event_id", "p_schedule", "p_result", "p_live"],
        biathlon_complete_event: ["p_event_id", "p_name", "p_season", "p_last_start"],
        biathlon_claim_push: ["p_token"],
      };
      const signature = signatures[name]; assert.ok(signature, name);
      try {
        const expression = `${quote(name)}(${signature.map((_, i) => `$${i + 1}`).join(",")})`;
        const result = await pg.query(name === "biathlon_claim_push" ? `select to_jsonb(row) value from ${expression} row` : `select ${expression} value`, signature.map((key) => value(args[key])));
        return { data: name === "biathlon_claim_push" ? result.rows.map((row) => row.value) : result.rows[0].value, error: null };
      } catch (error) { return { data: null, error }; }
    },
    from(table) {
      let columns = "*", mode = "select", record, single = false;
      const filters = [];
      const builder = {
        select(selected) { columns = selected.split(",").map(quote).join(","); return builder; },
        eq(column, expected) { filters.push([column, "=", expected]); return builder; },
        not(column, operator, expected) { assert.equal(operator, "is"); assert.equal(expected, null); filters.push([column, "is not null"]); return builder; },
        update(data) { mode = "update"; record = data; return builder; },
        upsert(data) { mode = "upsert"; record = data; return builder; },
        single() { single = true; return builder; },
        maybeSingle() { single = true; return builder; },
        async then(resolve) {
          try {
            const params = [];
            const bind = (item) => { params.push(value(item)); return `$${params.length}`; };
            let sql;
            if (mode === "upsert") {
              const keys = Object.keys(record);
              sql = `insert into ${quote(table)}(${keys.map(quote)}) values(${keys.map((key) => bind(record[key]))}) on conflict(key) do update set ${keys.filter((key) => key !== "key").map((key) => `${quote(key)}=excluded.${quote(key)}`).join(",")} returning *`;
            } else {
              sql = mode === "select" ? `select ${columns} from ${quote(table)}` : `update ${quote(table)} set ${Object.keys(record).map((key) => `${quote(key)}=${bind(record[key])}`).join(",")}`;
              if (filters.length) sql += " where " + filters.map(([column, operator, expected]) => `${quote(column)} ${operator}${operator === "=" ? " " + bind(expected) : ""}`).join(" and ");
              if (mode === "update") sql += " returning *";
            }
            const result = await pg.query(sql, params);
            return resolve({ data: single ? result.rows[0] ?? null : result.rows, error: null });
          } catch (error) { return resolve({ data: null, error }); }
        },
      };
      return builder;
    },
  };
}
