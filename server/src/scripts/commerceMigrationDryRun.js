import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildCommerceMigrationDryRun } from "../services/commerceMigrationDryRun.js";

function parseArgs(args) {
  const parsed = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (key === "--help") return { help: true };
    if (!["--source-json", "--target-json"].includes(key)) {
      throw new TypeError(`Unsupported option "${key}". This utility has no apply or database mode.`);
    }
    const value = args[index + 1];
    if (!value || value.startsWith("--")) throw new TypeError(`Option "${key}" requires a file path.`);
    parsed[key] = value;
    index += 1;
  }
  if (!parsed["--source-json"] || !parsed["--target-json"]) {
    throw new TypeError("Provide both --source-json and --target-json offline snapshot paths.");
  }
  return parsed;
}

async function loadSnapshot(path) {
  const text = await readFile(resolve(path), "utf8");
  return JSON.parse(text);
}

export async function runCommerceMigrationDryRun(args = process.argv.slice(2)) {
  const options = parseArgs(args);
  if (options.help) {
    process.stdout.write("Offline-only reconciliation. No database or network access; no writes.\nUsage: node server/src/scripts/commerceMigrationDryRun.js --source-json <path> --target-json <path>\n");
    return;
  }
  const [source, target] = await Promise.all([
    loadSnapshot(options["--source-json"]),
    loadSnapshot(options["--target-json"]),
  ]);
  const report = buildCommerceMigrationDryRun(source, target);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runCommerceMigrationDryRun().catch((error) => {
    console.error(`Commerce migration dry-run failed: ${error.message}`);
    process.exitCode = 1;
  });
}
