import assert from "node:assert/strict";
import test from "node:test";
import { resolveReplicaHostname, tailscaleSupervisorConfig } from "../src/services/tailscaleSupervisor.js";
import { healthStatus } from "../src/services/health.js";

test("resolveReplicaHostname preserves single-replica default hostname", () => {
  assert.equal(resolveReplicaHostname({}), "railway-ad-style");
  assert.equal(resolveReplicaHostname({ TAILSCALE_HOSTNAME: "adstyle-api" }), "adstyle-api");
});

test("resolveReplicaHostname generates unique DNS-safe Tailscale hostnames per Railway replica", () => {
  const h1 = resolveReplicaHostname({
    TAILSCALE_HOSTNAME: "railway-ad-style",
    RAILWAY_REPLICA_ID: "a1b2c3d4-9999-4444-8888-000011112222",
  });
  const h2 = resolveReplicaHostname({
    TAILSCALE_HOSTNAME: "railway-ad-style",
    RAILWAY_REPLICA_ID: "e5f6g7h8-9999-4444-8888-000011112222",
  });
  assert.equal(h1, "railway-ad-style-a1b2c3d4");
  assert.equal(h2, "railway-ad-style-e5f6g7h8");
  assert.notEqual(h1, h2);
  assert.equal(tailscaleSupervisorConfig({ RAILWAY_REPLICA_ID: "a1b2c3d4-0000" }).hostname, "railway-ad-style-a1b2c3d4");
});

test("healthStatus includes sanitized short replica id when RAILWAY_REPLICA_ID is set", () => {
  const status = healthStatus({
    mongoReady: true,
    tailscaleEnabled: true,
    tailscaleStatus: { isTailscaleReady: () => true, isSocks5Ready: () => true },
    replicaId: "9f8e7d6c-1234-5678-90ab-cdef12345678",
  });
  assert.equal(status.status, "ok");
  assert.equal(status.replica, "9f8e7d6c");
});
