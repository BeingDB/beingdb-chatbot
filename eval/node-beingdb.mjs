// Load the BeingDB runtime and a dataset in Node (no model).
// dataFile loads another export instead (.json or .json.gz), e.g. a pinned
// older revision for tests that replay recorded runs.
import { readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { createBeingDB } from "beingdb-wasm";
import { datasetDir } from "../scripts/lib/server.mjs";

const readJson = (name) => JSON.parse(readFileSync(path.join(datasetDir, name), "utf8"));
export const manifest = readJson("manifest.json");
export const chatbot = readJson("chatbot.json");

export async function loadBeingDB({ dataFile = path.join(datasetDir, manifest.export.file) } = {}) {
  const bytes = readFileSync(dataFile);
  const db = await createBeingDB();
  const summary = await db.load((dataFile.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8"));
  return { db, summary };
}
