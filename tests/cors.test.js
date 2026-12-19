import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, describe, it } from "node:test";

process.env.CLIENT_ORIGIN = "http://storefront.test";

const { default: app } = await import("../server/src/app.js");

let server;
let base;

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

describe("storefront CORS", () => {
  const origin = "http://storefront.test";
  const allowedMethods = "GET, POST, PUT, OPTIONS";

  it("allows GET, POST, PUT, and OPTIONS for the configured storefront origin", async () => {
    const cases = [
      ["GET", "/api/public/customer/auth/session", undefined, 200],
      ["POST", "/api/public/customer/auth/logout", "{}", 200],
      ["PUT", "/api/public/customer/cart", JSON.stringify({ items: [] }), 401],
      ["OPTIONS", "/api/public/customer/cart", undefined, 204],
    ];

    for (const [method, path, body, expectedStatus] of cases) {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: {
          Origin: origin,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(method === "OPTIONS" ? { "Access-Control-Request-Method": "PUT" } : {}),
        },
        body,
      });
      assert.equal(response.status, expectedStatus, `${method} ${path}`);
      assert.equal(response.headers.get("access-control-allow-origin"), origin);
      assert.equal(response.headers.get("access-control-allow-credentials"), "true");
      assert.equal(response.headers.get("access-control-allow-methods"), allowedMethods);
    }
  });

  it("answers GET, POST, and PUT preflights without broadening the allowed origin", async () => {
    for (const method of ["GET", "POST", "PUT"]) {
      const response = await fetch(`${base}/api/public/customer/cart`, {
        method: "OPTIONS",
        headers: { Origin: origin, "Access-Control-Request-Method": method },
      });
      assert.equal(response.status, 204, `${method} preflight`);
      assert.equal(response.headers.get("access-control-allow-origin"), origin);
      assert.equal(response.headers.get("access-control-allow-methods"), allowedMethods);
    }

    const rejected = await fetch(`${base}/api/public/customer/cart`, {
      method: "OPTIONS",
      headers: { Origin: "https://not-allowed.example", "Access-Control-Request-Method": "PUT" },
    });
    assert.equal(rejected.status, 403);
    assert.equal(rejected.headers.get("access-control-allow-origin"), null);
  });
});
