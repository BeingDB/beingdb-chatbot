// Shared page bootstrap: BeingDB + live schema + prompt, then the model.
import { loadBeingDB } from "./beingdb.js";
import { buildSchema } from "./schema.js";
import { buildPrompt } from "./prompt.js";
import { WebLLMGenerator, DEFAULT_MODEL, webgpuInfo } from "./generator.js";

export async function setupDatabase(log, config) {
  log("Loading BeingDB WASM and the facts…");
  const { db, summary, manifest, timings } = await loadBeingDB();
  const t = performance.now();
  const schema = await buildSchema(db);
  const prompt = buildPrompt(schema, config);
  timings.schemaMs = performance.now() - t;
  log(
    `BeingDB ${db.version.beingdb} ready: ${manifest.id} ${manifest.version}, ${summary.predicates} predicates / ${summary.facts} facts ` +
      `(wasm ${timings.wasmMs.toFixed(0)} ms, fetch ${timings.fetchMs.toFixed(0)} ms, load ${timings.loadMs.toFixed(0)} ms, ` +
      `schema ${timings.schemaMs.toFixed(0)} ms; prompt ${prompt.chars} chars)`,
  );
  return { db, summary, manifest, timings, schema, prompt };
}

// Models offered in the chatbot's model picker.
// downloadGB: weight files on Hugging Face (records in ndarray-cache.json).
export const CHAT_MODELS = [
  { id: "Llama-3.2-3B-Instruct-q4f16_1-MLC", label: "Meta Llama 3.2 3B Instruct", downloadGB: 1.8, note: "recommended" },
  { id: "MiniCPM5-2B-q4f16_1-MLC", label: "OpenBMB MiniCPM5 2B", downloadGB: 1.4, note: "needs less memory" },
];

export const modelIdFromURL = () => new URLSearchParams(location.search).get("model") || DEFAULT_MODEL;
export const modelIsCached = (modelId = modelIdFromURL()) => new WebLLMGenerator(modelId).isCached();

export async function setupModel(log, progress, generatorOptions = {}, modelId = modelIdFromURL()) {
  const gpu = await webgpuInfo();
  if (!gpu.ok) throw new Error("WebGPU is not available in this browser, so the local model cannot run.");
  if (!gpu.f16 && modelId.includes("q4f16")) log("Warning: this GPU lacks shader-f16; a q4f32 model may be required.");
  const generator = new WebLLMGenerator(modelId, generatorOptions);
  const cached = await generator.isCached();
  log(`Loading ${modelId} (${cached ? "from browser cache" : "first download"}, ~${Math.round(generator.record.vram_required_MB)} MB VRAM)…`);
  await generator.load((p) => progress(p));
  const storage = navigator.storage?.estimate ? await navigator.storage.estimate() : {};
  const info = {
    modelId,
    cached,
    f16: gpu.f16,
    loadMs: generator.loadMs,
    vramMB: generator.record.vram_required_MB,
    storageMB: storage.usage ? storage.usage / 1e6 : undefined,
    jsHeapMB: performance.memory ? performance.memory.usedJSHeapSize / 1e6 : undefined,
    userAgent: navigator.userAgent,
  };
  log(`Model ready in ${(info.loadMs / 1000).toFixed(1)} s${info.storageMB ? `; origin storage ${info.storageMB.toFixed(0)} MB` : ""}`);
  return { generator, info };
}
