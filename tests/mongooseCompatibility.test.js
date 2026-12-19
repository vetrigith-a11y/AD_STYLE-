import assert from "node:assert/strict";
import test from "node:test";
import AdminUser from "../server/src/models/AdminUser.js";

test("AdminUser validation remains compatible with promise-based Mongoose middleware", async () => {
  const missingSignInId = new AdminUser({ name: "Owner", passwordHash: "hash" });
  await assert.rejects(missingSignInId.validate(), (error) => {
    assert.equal(error.name, "ValidationError");
    assert.ok(error.errors.username);
    return true;
  });

  const valid = new AdminUser({ name: "Owner", username: "owner", passwordHash: "hash" });
  await assert.doesNotReject(valid.validate());
});
