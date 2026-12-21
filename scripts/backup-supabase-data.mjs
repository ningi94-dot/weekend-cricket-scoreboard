import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const PAGE_SIZE = 1000;
const tables = [
  { name: "tournaments", order: "id.asc" },
  { name: "players", order: "id.asc" },
  { name: "matches", order: "id.asc" },
  { name: "match_squads", order: "match_id.asc,player_id.asc" },
  { name: "innings", order: "id.asc" },
  { name: "deliveries", order: "innings_id.asc,sequence_number.asc,id.asc" },
];

const localEnv = await readLocalEnv(path.resolve(".env.local"));
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || localEnv.NEXT_PUBLIC_SUPABASE_URL;
const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || localEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

if (!supabaseUrl || !publishableKey) {
  throw new Error("Supabase URL or publishable key is missing from .env.local.");
}

const timestamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
const backupRoot = path.resolve(process.argv[2] || "backups");
const finalDirectory = path.join(backupRoot, `supabase-${timestamp}`);
const partialDirectory = `${finalDirectory}.partial`;
await mkdir(partialDirectory, { recursive: true });

const manifest = {
  format: "weekend-cricket-scoreboard-json-backup-v1",
  createdAt: new Date().toISOString(),
  sourceProject: new URL(supabaseUrl).hostname,
  tables: {},
};

for (const table of tables) {
  const rows = await fetchTable(table.name, table.order);
  const json = `${JSON.stringify(rows, null, 2)}\n`;
  const fileName = `${table.name}.json`;
  await writeFile(path.join(partialDirectory, fileName), json, "utf8");
  manifest.tables[table.name] = {
    file: fileName,
    rows: rows.length,
    sha256: createHash("sha256").update(json).digest("hex"),
  };
}

await writeFile(path.join(partialDirectory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
await writeFile(
  path.join(partialDirectory, "README.txt"),
  [
    "Weekend Cricket Scoreboard data backup",
    `Created: ${manifest.createdAt}`,
    "",
    "This snapshot contains core public cricket data only.",
    "It does not contain API keys, Supabase authentication users, or private AI usage logs.",
    "Keep this folder private. Use manifest.json to verify row counts and SHA-256 checksums.",
    "The Supabase migration files in the application repository define the database schema.",
    "",
  ].join("\n"),
  "utf8",
);
await rename(partialDirectory, finalDirectory);

console.log(`Backup saved: ${finalDirectory}`);
for (const [table, details] of Object.entries(manifest.tables)) {
  console.log(`${table}: ${details.rows} rows`);
}

async function fetchTable(table, order) {
  const allRows = [];
  let total = null;
  for (let from = 0; total === null || from < total; from += PAGE_SIZE) {
    const url = new URL(`/rest/v1/${table}`, supabaseUrl);
    url.searchParams.set("select", "*");
    url.searchParams.set("order", order);
    const response = await fetch(url, {
      headers: {
        apikey: publishableKey,
        authorization: `Bearer ${publishableKey}`,
        prefer: "count=exact",
        range: `${from}-${from + PAGE_SIZE - 1}`,
        "range-unit": "items",
      },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      const detail = await response.text();
      throw new Error(`Unable to back up ${table}: HTTP ${response.status} ${detail.slice(0, 300)}`);
    }
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error(`Unable to back up ${table}: unexpected response.`);
    allRows.push(...rows);
    const contentRange = response.headers.get("content-range");
    const totalText = contentRange?.split("/")[1];
    if (totalText && totalText !== "*") total = Number(totalText);
    if (rows.length < PAGE_SIZE) break;
  }
  return allRows;
}

async function readLocalEnv(filePath) {
  try {
    const text = await readFile(filePath, "utf8");
    return Object.fromEntries(text.split(/\r?\n/).flatMap((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) return [];
      const separator = trimmed.indexOf("=");
      if (separator < 1) return [];
      const key = trimmed.slice(0, separator).trim();
      let value = trimmed.slice(separator + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      return [[key, value]];
    }));
  } catch {
    return {};
  }
}
