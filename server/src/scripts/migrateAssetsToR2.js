/*
 * Idempotent asset migration script for Cloudflare R2.
 *
 * SAFETY:
 *   - DRY-RUN BY DEFAULT: pass `--commit` explicitly to upload to R2.
 *   - Never deletes, renames, or moves any original source file.
 *   - Computes SHA-256 for every file and emits a manifest JSON.
 *   - Reports duplicate hashes (same bytes across multiple keys) without removing anything.
 *   - Checks R2 HEAD before upload: matching SHA-256 is skipped (idempotent), conflicting SHA-256 is refused.
 *
 * Usage (later Gate, NOT executed during Gate 2):
 *   node server/src/scripts/migrateAssetsToR2.js --source-dir "<storefront>/public/assets" [--dry-run | --commit] [--manifest "<path>"]
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { r2Config, r2Configured } from "../config/r2.js";
import { createObjectStorage, sha256Hex, validateObjectKey } from "../services/objectStorage.js";

const SCAN_FOLDERS = ["products", "3d-models", "images", "models"];
const MIME_MAP = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".gif": "image/gif",
  ".glb": "model/gltf-binary",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";
const MUTABLE_CACHE = "public, max-age=300";

function mimeOf(filePath) {
  return MIME_MAP[extname(filePath).toLowerCase()] || "application/octet-stream";
}

function cacheControlOf(objectKey) {
  if (/\.(json|txt)$/i.test(objectKey)) return MUTABLE_CACHE;
  return IMMUTABLE_CACHE;
}

async function walkFiles(dir) {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

/**
 * Scans `sourceDir` and builds a deterministic SHA-256 migration plan without touching any files.
 */
export async function planMigration({ sourceDir, folders = SCAN_FOLDERS } = {}) {
  if (!sourceDir) throw new Error("sourceDir is required.");
  const root = resolve(sourceDir);
  if (!existsSync(root)) throw new Error(`Source directory does not exist: ${root}`);

  const items = [];
  const byHash = new Map();
  let totalBytes = 0;

  for (const folder of folders) {
    const dir = resolve(root, folder);
    if (!dir.startsWith(root + sep) || !existsSync(dir)) continue;
    const found = (await walkFiles(dir)).sort();
    for (const full of found) {
      const rel = relative(root, full).split(sep).join("/");
      const objectKey = validateObjectKey(`assets/${rel}`);
      const buffer = await readFile(full);
      const info = await stat(full);
      const sha256 = sha256Hex(buffer);
      const entry = {
        key: objectKey,
        relativePath: rel,
        size: info.size,
        sha256,
        contentType: mimeOf(full),
        cacheControl: cacheControlOf(objectKey),
      };
      items.push(entry);
      totalBytes += info.size;
      if (!byHash.has(sha256)) byHash.set(sha256, []);
      byHash.get(sha256).push(objectKey);
    }
  }

  const duplicates = [];
  for (const [sha256, keys] of byHash.entries()) {
    if (keys.length > 1) duplicates.push({ sha256, count: keys.length, keys });
  }

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    sourceDir: root,
    totalFiles: items.length,
    totalBytes,
    uniqueHashes: byHash.size,
    duplicateGroups: duplicates.length,
    duplicates,
    items,
  };
}

/**
 * Runs a dry-run (default) or committed R2 migration.
 * Never deletes or modifies any source file.
 */
export async function runMigration({
  sourceDir,
  dryRun = true,
  storage = null,
  manifestPath = "",
  folders = SCAN_FOLDERS,
} = {}) {
  const plan = await planMigration({ sourceDir, folders });
  const results = [];
  let uploaded = 0;
  let skipped = 0;
  let conflicts = 0;
  let errors = 0;

  if (!dryRun) {
    const r2 = storage || createObjectStorage();
    for (const item of plan.items) {
      const abs = resolve(plan.sourceDir, item.relativePath);
      const buffer = await readFile(abs);
      if (sha256Hex(buffer) !== item.sha256) {
        conflicts += 1;
        results.push({ key: item.key, action: "conflict", reason: "Source file changed during migration." });
        continue;
      }
      try {
        const res = await r2.putObject(item.key, buffer, {
          contentType: item.contentType,
          cacheControl: item.cacheControl,
          sha256: item.sha256,
          allowOverwrite: false,
          metadata: { source: "migration" },
        });
        if (res.skipped) {
          skipped += 1;
          results.push({ key: item.key, action: "skipped_duplicate", sha256: item.sha256, size: item.size });
        } else {
          uploaded += 1;
          results.push({ key: item.key, action: "uploaded_verified", sha256: item.sha256, size: item.size });
        }
      } catch (err) {
        if (err?.status === 409) {
          conflicts += 1;
          results.push({ key: item.key, action: "conflict", reason: err.message });
        } else {
          errors += 1;
          results.push({ key: item.key, action: "error", reason: err?.message || "Upload failed." });
        }
      }
    }
  } else {
    for (const item of plan.items) {
      results.push({ key: item.key, action: "dry_run_would_upload", sha256: item.sha256, size: item.size });
    }
  }

  const report = {
    ...plan,
    dryRun,
    summary: {
      totalFiles: plan.totalFiles,
      totalBytes: plan.totalBytes,
      duplicateGroups: plan.duplicateGroups,
      uploaded,
      skipped,
      conflicts,
      errors,
    },
    results,
  };

  if (manifestPath) {
    const outPath = resolve(manifestPath);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }

  return report;
}

function parseArgs(argv) {
  const args = { dryRun: true, sourceDir: "", manifestPath: "manifests/r2-migration-manifest.json" };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--commit") args.dryRun = false;
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--source-dir") args.sourceDir = argv[++i] || "";
    else if (a === "--manifest") args.manifestPath = argv[++i] || "";
  }
  return args;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.sourceDir) {
    console.error("Usage: node server/src/scripts/migrateAssetsToR2.js --source-dir <assetsDir> [--dry-run | --commit] [--manifest <file>]");
    process.exit(1);
  }
  if (!args.dryRun && !r2Configured(r2Config())) {
    console.error("Refusing --commit: R2 environment variables are not configured.");
    process.exit(1);
  }
  const report = await runMigration(args);
  console.log(JSON.stringify({ dryRun: report.dryRun, summary: report.summary, duplicates: report.duplicates }, null, 2));
  if (report.summary.conflicts > 0 || report.summary.errors > 0) process.exit(2);
}
