import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const readRepoFile = (rel) => readFileSync(join(repoRoot, rel), "utf8");

function stripSqlComments(sqlText) {
  return sqlText
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/--.*$/gm, "");
}

describe("SQL reserved keyword [LineNo] hardening", () => {
  it("quotes every SQL LineNo column reference in commerceRepositories.js", () => {
    const source = readRepoFile("server/src/services/commerceRepositories.js");
    const sqlLiterals = [...source.matchAll(/query\([^`]*`([\s\S]*?)`/g)].map((m) => m[1]);
    assert.ok(sqlLiterals.length >= 10, "expected SQL queries in commerceRepositories.js");
    const offenders = [];
    for (const sqlText of sqlLiterals) {
      const cleaned = stripSqlComments(sqlText);
      const hits = cleaned.match(/(?<![\[@.\w])LineNo(?!\])|(?<=\.)LineNo(?!\])/g);
      if (hits) offenders.push(sqlText.trim().slice(0, 120));
    }
    assert.deepEqual(offenders, [], `Found unbracketed SQL LineNo identifier(s): ${offenders.join(" | ")}`);
  });

  it("quotes every LineNo reference in sql/migrations/*.sql", () => {
    const dir = join(repoRoot, "sql/migrations");
    const files = readdirSync(dir).filter((name) => name.endsWith(".sql"));
    assert.ok(files.length >= 3);
    for (const file of files) {
      const cleaned = stripSqlComments(readFileSync(join(dir, file), "utf8"));
      const hits = cleaned.match(/(?<![\[@.\w])LineNo(?!\])|(?<=\.)LineNo(?!\])/g) || [];
      assert.equal(hits.length, 0, `${file} contains ${hits.length} unbracketed LineNo reference(s)`);
    }
  });

  it("keeps dbo.CartItems in migration 002 idempotency and partial-schema checks", () => {
    const sql002 = readRepoFile("sql/migrations/002-customer-commerce.sql");
    assert.match(sql002, /OBJECT_ID\(N'dbo\.CartItems', N'U'\) IS NULL/);
    assert.match(sql002, /OBJECT_ID\(N'dbo\.CartItems', N'U'\) IS NOT NULL/);
  });

  it("keeps migration 004 safe with placeholder guard, EXEC sys.sp_executesql, and no GO", () => {
    const sql004 = readRepoFile("sql/migrations/004-admin-business-data.sql");
    assert.match(sql004, /REPLACE_WITH_APPROVED_DISPOSABLE_DATABASE/);
    assert.equal((sql004.match(/EXEC sys\.sp_executesql/g) || []).length >= 2, true);
    assert.equal(/^\s*GO\s*$/m.test(sql004), false);
  });
});
