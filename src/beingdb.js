// Loads the BeingDB runtime and the dataset in data/ (written by scripts/dataset.mjs).
import { createBeingDB } from "beingdb-wasm";

async function get(name) {
  const url = new URL(`../data/${name}`, import.meta.url);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`failed to load ${url} (HTTP ${res.status})`);
  return res;
}

// chatbot.json: title, topic, suggestions and the model's worked examples.
export const loadConfig = async () => (await get("chatbot.json")).json();

export async function loadBeingDB() {
  const t0 = performance.now();
  const db = await createBeingDB();
  const t1 = performance.now();
  const manifest = await (await get("manifest.json")).json();
  // The checksum in the URL stops a browser from pairing a new manifest with a cached older export.
  const text = await (await get(`${manifest.export.file}?${manifest.export.sha256.slice(0, 12)}`)).text();
  const t2 = performance.now();
  const summary = await db.load(text);
  const t3 = performance.now();
  return { db, summary, manifest, timings: { wasmMs: t1 - t0, fetchMs: t2 - t1, loadMs: t3 - t2, dataBytes: text.length } };
}
