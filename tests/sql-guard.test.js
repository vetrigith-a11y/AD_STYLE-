import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { assertReadOnlySql } from "../server/src/services/sqlServer.js";

describe("read-only guard for the Sigma SQL Server", () => {
  it("allows plain SELECT and WITH … SELECT queries", () => {
    assertReadOnlySql("SELECT TOP 5 * FROM dbo.Master_Inventory_Product WHERE ID = @id");
    assertReadOnlySql("WITH l AS (SELECT ProductName FROM dbo.Trans_Inventory_SOM) SELECT * FROM l;");
    assertReadOnlySql("SELECT create_date, modify_date, LastUpdate FROM sys.tables"); // keywords inside identifiers are fine
    assertReadOnlySql("SELECT 'DELETE FROM x; DROP TABLE y' AS text"); // keywords inside string literals are fine
  });

  for (const statement of [
    "UPDATE dbo.Master_Inventory_Product SET Stock = 0",
    "INSERT INTO dbo.Online_Sales (ID) VALUES (1)",
    "DELETE FROM dbo.Trans_Inventory_SOM",
    "SELECT * INTO dbo.copy FROM dbo.Master_Inventory_Product",
    "SELECT 1; UPDATE dbo.Master_Inventory_Product SET Stock = 0",
    "WITH x AS (SELECT 1 AS a) DELETE FROM dbo.Online_Sales",
    "EXEC dbo.SomeProcedure",
    "SELECT * FROM OPENROWSET('SQLNCLI', 'x', 'SELECT 1')",
    "TRUNCATE TABLE dbo.Online_Sales",
    "DROP TABLE dbo.Online_Sales",
    "SELECT 1 /* */ ; DROP TABLE t",
    "MERGE dbo.t USING dbo.s ON 1=1 WHEN MATCHED THEN DELETE;",
  ]) {
    it(`refuses: ${statement}`, () => assert.throws(() => assertReadOnlySql(statement)));
  }

  for (const [file, minimum] of [["sqlInspect.js", 15], ["sqlVerifyLogin.js", 7]]) {
    it(`every query in ${file} passes the guard`, () => {
      const source = readFileSync(new URL(`../server/src/scripts/${file}`, import.meta.url), "utf8");
      const queries = [...source.matchAll(/readQuery\(`([\s\S]*?)`[,)]/g)].map((match) => match[1].replace(/\$\{[^}]*\}/g, "x"));
      assert.ok(queries.length >= minimum, `found ${queries.length} queries`);
      for (const text of queries) assert.doesNotThrow(() => assertReadOnlySql(text), text.slice(0, 120));
    });
  }
});
