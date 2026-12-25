import assert from "node:assert/strict";
import test from "node:test";
import { createCommerceRepositories } from "../src/services/commerceRepositories.js";

function createFakeDriver() {
  return {
    Char: (n) => ({ type: "Char", n }),
    Int: { type: "Int" },
    NVarChar: (n) => ({ type: "NVarChar", n }),
    BigInt: { type: "BigInt" },
    DateTime2: (n) => ({ type: "DateTime2", n }),
    Bit: { type: "Bit" },
    Decimal: (p, s) => ({ type: "Decimal", p, s }),
    ISOLATION_LEVEL: { SERIALIZABLE: 4 },
    Transaction: class FakeTransaction {
      constructor(pool) {
        this.pool = pool;
      }
      async begin() { this.pool.events.push("BEGIN"); }
      async commit() { this.pool.events.push("COMMIT"); }
      async rollback() { this.pool.events.push("ROLLBACK"); }
    },
    Request: class FakeRequest {
      constructor(target) {
        this.target = target;
        this.params = {};
      }
      input(name, _type, value) {
        this.params[name] = value;
        return this;
      }
      async query(statement) {
        const pool = this.target.pool || this.target;
        pool.statements.push(statement.trim());
        if (/SELECT OrderId FROM dbo\.Orders/.test(statement)) {
          return { recordset: pool.exists ? [{ OrderId: this.params.orderId }] : [] };
        }
        if (/DELETE FROM dbo\.Orders/.test(statement)) {
          return { rowsAffected: [pool.deleteCount ?? 1] };
        }
        return { recordset: [], rowsAffected: [1] };
      }
    },
  };
}

test("deleteById clears circular FK and deletes child rows in FK-safe order", async () => {
  const pool = { events: [], statements: [], exists: true, deleteCount: 1 };
  const repos = createCommerceRepositories({ getPool: async () => pool, driver: createFakeDriver() });
  const id = "507f1f77bcf86cd799439011";
  const result = await repos.orders.deleteById(id);

  assert.deepEqual(result, { deleted: true, deletedCount: 1 });
  assert.deepEqual(pool.events, ["BEGIN", "COMMIT"]);
  const order = pool.statements.map((s) => s.match(/^(SELECT|UPDATE|DELETE) (?:FROM )?([\w.]+)/i)?.[0]);
  assert.deepEqual(order, [
    "SELECT OrderId",
    "UPDATE dbo.Orders",
    "DELETE FROM dbo.PaymentWebhookEvents",
    "DELETE FROM dbo.PaymentTransactions",
    "DELETE FROM dbo.CouponRedemptions",
    "DELETE FROM dbo.OrderReservations",
    "DELETE FROM dbo.StockMovements",
    "DELETE FROM dbo.OrderItems",
    "DELETE FROM dbo.AdminNotificationReads",
    "DELETE FROM dbo.AdminNotifications",
    "DELETE FROM dbo.Orders",
  ]);
});

test("deleteById returns deleted:false when order is missing without running deletes", async () => {
  const pool = { events: [], statements: [], exists: false, deleteCount: 0 };
  const repos = createCommerceRepositories({ getPool: async () => pool, driver: createFakeDriver() });
  const result = await repos.orders.deleteById("507f1f77bcf86cd799439011");

  assert.deepEqual(result, { deleted: false, deletedCount: 0 });
  assert.equal(pool.statements.length, 1);
  assert.deepEqual(pool.events, ["BEGIN", "COMMIT"]);
});

test("deleteAll deletes child rows in FK-safe order and returns total deleted count", async () => {
  const pool = { events: [], statements: [], deleteCount: 4 };
  const repos = createCommerceRepositories({ getPool: async () => pool, driver: createFakeDriver() });
  const result = await repos.orders.deleteAll();

  assert.deepEqual(result, { deletedCount: 4 });
  assert.deepEqual(pool.events, ["BEGIN", "COMMIT"]);
  assert.match(pool.statements[0], /^UPDATE dbo\.Orders SET CurrentPaymentTransactionId = NULL/);
  assert.match(pool.statements[pool.statements.length - 1], /^DELETE FROM dbo\.Orders;$/);
});
