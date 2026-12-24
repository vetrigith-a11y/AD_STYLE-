/*
 * Shop PC Asset Sync Agent (code prepared for a later approved Gate — DO NOT install/run on Shop PC during Gate 2).
 *
 * Target permanent Shop PC directory: D:\ADSTYLE_ASSETS\ (override via SHOP_PC_ASSETS_DIR).
 *
 * SAFETY & DESIGN:
 *   - Outbound HTTPS only (uses objectStorage.js S3-compatible R2 reads; no inbound ports).
 *   - Never deletes, moves, or overwrites conflicting Shop PC original files.
 *   - Verifies byte size and SHA-256 on every downloaded object before atomic rename into place.
 *   - Tracks sync status per object in `<targetDir>/_sync-manifest.json`:
 *       pending_shop_pc | synced | conflict
 *   - When a local file differs from R2 (different SHA-256), marks `conflict` and optionally stores
 *     the remote copy under `<targetDir>/_conflicts/<timestamp>/<key>` without modifying the original.
 *   - Dry-run by default (`--dry-run`); pass `--once` or `--watch` explicitly when approved.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { r2Config, r2Configured } from "../config/r2.js";
import { createObjectStorage, sha256Hex, SYNC_STATUS, validateObjectKey } from "../services/objectStorage.js";

export const DEFAULT_SHOP_PC_ASSETS_DIR = "D:\\ADSTYLE_ASSETS";
export const SYNC_PREFIXES = Object.freeze(["assets/products/", "assets/3d-models/", "assets/images/", "assets/models/"]);

const manifestFile = (rootDir) => join(resolve(rootDir), "_sync-manifest.json");
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

/** Traversal-safe target path inside `rootDir` for an R2 object key. */
export function safeLocalTarget(rootDir, objectKey) {
  const safeKey = validateObjectKey(objectKey);
  const root = resolve(rootDir);
  const absolute = resolve(root, ...safeKey.split("/"));
  if (!absolute.startsWith(root + sep)) {
    throw new Error(`Refusing unsafe local path for key: ${safeKey}`);
  }
  return absolute;
}

async function readManifest(rootDir) {
  const path = manifestFile(rootDir);
  if (!existsSync(path)) return { version: 1, updatedAt: null, entries: {} };
  try {
    const parsed = JSON.parse(await readFile(path, "utf8"));
    return { version: 1, updatedAt: parsed.updatedAt || null, entries: parsed.entries || {} };
  } catch {
    return { version: 1, updatedAt: null, entries: {} };
  }
}

async function writeManifest(rootDir, manifest) {
  const path = manifestFile(rootDir);
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  manifest.updatedAt = new Date().toISOString();
  await writeFile(tmp, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  await rename(tmp, path);
}

async function listAllObjects(storage, prefix) {
  const all = [];
  let token;
  do {
    const page = await storage.listObjectsV2({ prefix, continuationToken: token });
    all.push(...page.objects);
    token = page.isTruncated ? page.nextContinuationToken : null;
  } while (token);
  return all;
}

/**
 * Performs one outbound HTTPS sync pass from R2 into `targetDir`.
 * Never deletes or overwrites conflicting local files.
 */
export async function syncOnce({
  targetDir = process.env.SHOP_PC_ASSETS_DIR || DEFAULT_SHOP_PC_ASSETS_DIR,
  storage = null,
  prefixes = SYNC_PREFIXES,
  dryRun = true,
  saveConflictsCopy = true,
} = {}) {
  const r2 = storage || createObjectStorage();
  const root = resolve(targetDir);
  const manifest = dryRun ? await readManifest(root) : await readManifest(root);
  const summary = { synced: 0, skipped: 0, downloaded: 0, pending: 0, conflicts: 0, errors: 0 };
  const actions = [];

  for (const prefix of prefixes) {
    const objects = await listAllObjects(r2, prefix);
    for (const remote of objects) {
      let targetPath;
      try {
        targetPath = safeLocalTarget(root, remote.key);
      } catch (err) {
        summary.errors += 1;
        actions.push({ key: remote.key, status: "error", reason: err.message });
        continue;
      }

      let head;
      try {
        head = await r2.headObject(remote.key);
      } catch (err) {
        summary.errors += 1;
        actions.push({ key: remote.key, status: "error", reason: err.message });
        continue;
      }
      if (!head.exists) continue;

      const remoteSha = head.sha256 ? head.sha256.toLowerCase() : null;
      const remoteSize = head.size;

      if (existsSync(targetPath)) {
        const localStat = await stat(targetPath);
        const localBuf = await readFile(targetPath);
        const localSha = sha256Hex(localBuf);
        if (remoteSha && localSha === remoteSha && (remoteSize === null || localStat.size === remoteSize)) {
          summary.synced += 1;
          summary.skipped += 1;
          manifest.entries[remote.key] = {
            syncStatus: SYNC_STATUS.SYNCED,
            sha256: localSha,
            size: localStat.size,
            checkedAt: new Date().toISOString(),
          };
          actions.push({ key: remote.key, status: SYNC_STATUS.SYNCED, action: "already_matches" });
          continue;
        }
        if (!remoteSha && remoteSize !== null && localStat.size === remoteSize) {
          summary.synced += 1;
          summary.skipped += 1;
          manifest.entries[remote.key] = {
            syncStatus: SYNC_STATUS.SYNCED,
            sha256: localSha,
            size: localStat.size,
            checkedAt: new Date().toISOString(),
          };
          actions.push({ key: remote.key, status: SYNC_STATUS.SYNCED, action: "size_matches_no_remote_hash" });
          continue;
        }

        // Different content at the same key: NEVER overwrite the Shop PC original!
        summary.conflicts += 1;
        let conflictCopyPath = null;
        if (!dryRun && saveConflictsCopy) {
          const obj = await r2.getObject(remote.key);
          if (obj.exists && obj.buffer) {
            conflictCopyPath = resolve(root, "_conflicts", stamp(), ...remote.key.split("/"));
            if (conflictCopyPath.startsWith(root + sep)) {
              await mkdir(dirname(conflictCopyPath), { recursive: true });
              await writeFile(conflictCopyPath, obj.buffer);
            }
          }
        }
        manifest.entries[remote.key] = {
          syncStatus: SYNC_STATUS.CONFLICT,
          localSha256: localSha,
          remoteSha256: remoteSha,
          localSize: localStat.size,
          remoteSize,
          conflictCopyPath,
          detectedAt: new Date().toISOString(),
        };
        actions.push({ key: remote.key, status: SYNC_STATUS.CONFLICT, action: "preserved_local_original", conflictCopyPath });
        continue;
      }

      // Missing locally -> download (or mark pending in dry-run)
      if (dryRun) {
        summary.pending += 1;
        manifest.entries[remote.key] = {
          syncStatus: SYNC_STATUS.PENDING_SHOP_PC,
          remoteSha256: remoteSha,
          remoteSize,
          checkedAt: new Date().toISOString(),
        };
        actions.push({ key: remote.key, status: SYNC_STATUS.PENDING_SHOP_PC, action: "dry_run_would_download" });
        continue;
      }

      try {
        const obj = await r2.getObject(remote.key);
        if (!obj.exists || !obj.buffer) {
          summary.errors += 1;
          actions.push({ key: remote.key, status: "error", reason: "Remote object disappeared during sync." });
          continue;
        }
        const actualSha = sha256Hex(obj.buffer);
        if (remoteSha && actualSha !== remoteSha) {
          summary.errors += 1;
          actions.push({ key: remote.key, status: "error", reason: "Downloaded SHA-256 mismatch." });
          continue;
        }
        if (remoteSize !== null && obj.buffer.length !== remoteSize) {
          summary.errors += 1;
          actions.push({ key: remote.key, status: "error", reason: "Downloaded byte size mismatch." });
          continue;
        }
        await mkdir(dirname(targetPath), { recursive: true });
        const tmpPath = `${targetPath}.${process.pid}.part`;
        await writeFile(tmpPath, obj.buffer);
        await rename(tmpPath, targetPath);
        summary.downloaded += 1;
        summary.synced += 1;
        manifest.entries[remote.key] = {
          syncStatus: SYNC_STATUS.SYNCED,
          sha256: actualSha,
          size: obj.buffer.length,
          syncedAt: new Date().toISOString(),
        };
        actions.push({ key: remote.key, status: SYNC_STATUS.SYNCED, action: "downloaded_verified" });
      } catch (err) {
        summary.errors += 1;
        actions.push({ key: remote.key, status: "error", reason: err.message });
      }
    }
  }

  if (!dryRun) {
    await writeManifest(root, manifest);
  }
  return { targetDir: root, dryRun, summary, actions, manifest };
}

function parseArgs(argv) {
  const args = { dryRun: true, watch: false, intervalSec: 60, targetDir: process.env.SHOP_PC_ASSETS_DIR || DEFAULT_SHOP_PC_ASSETS_DIR };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--once") args.dryRun = false;
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--watch") {
      args.dryRun = false;
      args.watch = true;
    } else if (a === "--interval") args.intervalSec = Math.max(15, Number(argv[++i]) || 60);
    else if (a === "--target-dir") args.targetDir = argv[++i] || args.targetDir;
  }
  return args;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const args = parseArgs(process.argv.slice(2));
  if (!r2Configured(r2Config())) {
    console.error("Refusing sync: R2 environment variables are not configured.");
    process.exit(1);
  }
  const runPass = async () => {
    const report = await syncOnce({ targetDir: args.targetDir, dryRun: args.dryRun });
    console.log(JSON.stringify({ targetDir: report.targetDir, dryRun: report.dryRun, summary: report.summary }, null, 2));
    return report;
  };
  const first = await runPass();
  if (!args.watch) {
    if (first.summary.conflicts > 0 || first.summary.errors > 0) process.exit(2);
  } else {
    setInterval(() => {
      runPass().catch((err) => console.error(`Shop PC sync pass failed: ${err.message}`));
    }, args.intervalSec * 1000);
  }
}
