import { randomBytes } from "node:crypto";
import { PERMISSIONS } from "../../server/src/middleware/auth.js";

function present(record) {
  if (!record) return null;
  return {
    ...record,
    notificationPrefs: { ...record.notificationPrefs },
    permissions: Object.keys(PERMISSIONS).filter((permission) => PERMISSIONS[permission].includes(record.role)),
    toSafeJSON() {
      return {
        id: String(this._id),
        name: this.name,
        username: this.username,
        email: this.email,
        role: this.role,
        active: this.active,
        avatar: this.avatar,
        notificationPrefs: this.notificationPrefs,
        lastLoginAt: this.lastLoginAt,
        createdAt: this.createdAt,
      };
    },
  };
}

export function createMemoryAdminAuthRepository() {
  const users = new Map();
  const normalize = (value) => String(value || "").trim().toLowerCase();
  const hasIdentifierConflict = ({ username, email, excludeId }) => {
    const identifiers = [username, email].filter(Boolean).map(normalize);
    return [...users.values()].some((user) => {
      if (String(user._id) === String(excludeId || "")) return false;
      return identifiers.some((identifier) => [user.username, user.email].some((value) => value && normalize(value) === identifier));
    });
  };
  const conflictError = () => {
    const error = new Error("That username or email is already in use.");
    error.status = 409;
    return error;
  };
  const repository = {
    async findById(id) {
      return present(users.get(String(id)));
    },
    async findByLogin(login) {
      const key = normalize(login);
      const matches = [...users.values()].filter((user) => normalize(user.username) === key || normalize(user.email) === key);
      return matches.length === 1 ? present(matches[0]) : null;
    },
    async findUsers() {
      return [...users.values()].sort((a, b) => a.createdAt - b.createdAt).map(present);
    },
    async countUsers() {
      return users.size;
    },
    async existsByUsername(username) {
      return hasIdentifierConflict({ username });
    },
    async existsByEmail(email) {
      return hasIdentifierConflict({ email });
    },
    async createUser({ name, username, email, passwordHash, role }) {
      const normalizedUsername = normalize(username);
      const normalizedEmail = normalize(email);
      if (hasIdentifierConflict({ username: normalizedUsername, email: normalizedEmail })) throw conflictError();
      const id = randomBytes(12).toString("hex");
      const now = new Date();
      const record = {
        _id: id,
        name,
        username: normalizedUsername,
        email: normalizedEmail,
        passwordHash,
        role,
        active: true,
        avatar: "",
        tokenVersion: 0,
        notificationPrefs: { newOrders: true, lowStock: true, reviews: true },
        lastLoginAt: undefined,
        failedLogins: 0,
        lockUntil: undefined,
        createdAt: now,
        updatedAt: now,
      };
      users.set(id, record);
      return present(record);
    },
    async recordFailedLogin(id) {
      const record = users.get(String(id));
      if (!record) return;
      record.failedLogins += 1;
      if (record.failedLogins >= 5) {
        record.failedLogins = 0;
        record.lockUntil = new Date(Date.now() + 15 * 60 * 1000);
      }
    },
    async recordSuccessfulLogin(id) {
      const record = users.get(String(id));
      if (!record || !record.active) return false;
      record.failedLogins = 0;
      record.lockUntil = undefined;
      record.lastLoginAt = new Date();
      return true;
    },
    async updateProfile(id, values) {
      const record = users.get(String(id));
      if (!record) return null;
      const normalized = {
        ...values,
        username: normalize(values.username),
        email: normalize(values.email),
      };
      if (hasIdentifierConflict({ ...normalized, excludeId: id })) throw conflictError();
      Object.assign(record, normalized, { updatedAt: new Date() });
      return present(record);
    },
    async updateNotificationPrefs(id, prefs) {
      const record = users.get(String(id));
      if (!record) return null;
      record.notificationPrefs = { ...prefs };
      record.updatedAt = new Date();
      return present(record);
    },
    async updatePassword(id, passwordHash) {
      const record = users.get(String(id));
      if (!record || !record.active) return null;
      record.passwordHash = passwordHash;
      record.tokenVersion += 1;
      return present(record);
    },
    async revokeSessions(id, tokenVersion) {
      const record = users.get(String(id));
      if (!record || record.tokenVersion !== tokenVersion) return false;
      record.tokenVersion += 1;
      return true;
    },
    async resetPassword(id, passwordHash) {
      const record = users.get(String(id));
      if (!record) return null;
      record.passwordHash = passwordHash;
      record.active = true;
      record.failedLogins = 0;
      record.lockUntil = undefined;
      record.tokenVersion += 1;
      return present(record);
    },
    async updateAccess({ id, actorId, role, active, invalidateSessions }) {
      const record = users.get(String(id));
      if (!record) return { error: "missing" };
      if (String(id) === String(actorId)) return { error: "self" };
      const nextRole = role || record.role;
      const nextActive = active === undefined ? record.active : active;
      const losingOwner = record.role === "owner" && (nextRole !== "owner" || !nextActive);
      const activeOwners = [...users.values()].filter((user) => user.role === "owner" && user.active).length;
      if (losingOwner && activeOwners <= 1) return { error: "lastOwner" };
      record.role = nextRole;
      record.active = nextActive;
      if (invalidateSessions) record.tokenVersion += 1;
      return { user: present(record) };
    },
    testOnly: {
      snapshotByLogin(login) {
        const key = normalize(login);
        const record = [...users.values()].find((user) => normalize(user.username) === key || normalize(user.email) === key);
        return record ? {
          failedLogins: record.failedLogins,
          lockUntil: record.lockUntil,
          active: record.active,
          role: record.role,
          tokenVersion: record.tokenVersion,
        } : null;
      },
      expireLock(login) {
        const key = normalize(login);
        const record = [...users.values()].find((user) => normalize(user.username) === key || normalize(user.email) === key);
        if (record) record.lockUntil = new Date(0);
      },
    },
  };
  return repository;
}
