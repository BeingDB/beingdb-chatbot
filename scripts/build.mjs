#!/usr/bin/env node
// Build the chatbot for a dataset repository (dataset.json, chatbot.json and
// predicates/) as a static site:
//
//   npm run build -- REPOSITORY [--out DIR]      default: dist/site
//
// Needs BeingDB, like scripts/dataset.mjs. Fails, leaving any earlier site as it
// was, if a fact or a worked example in chatbot.json is wrong.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createBeingDB } from "beingdb-wasm";
import { buildPrompt, DEFAULT_TERMS } from "../src/prompt.js";
import { buildSchema } from "../src/schema.js";
import { MAX_GUIDANCE_CHARS } from "../src/supplement.js";
import { build as buildDataset } from "./dataset.mjs";
import { root, runtimeDir, webllmDir } from "./lib/server.mjs";

// Above this the prompt crowds a small model's context window (about 4,000 tokens).
const PROMPT_WARN_CHARS = 14000;
const RUNTIME_FILES = ["beingdb.js", "version.js", "main.bc.wasm.js", "main.bc.wasm.assets"];

const isText = (v) => typeof v === "string" && v.trim() !== "";

export function configProblems(config) {
  const problems = [];
  const ai = config?.supplementaryKnowledge;
  if (ai !== undefined) {
    if (typeof ai?.enabled !== "boolean") problems.push(`"supplementaryKnowledge" needs "enabled": true or false`);
    for (const key of Object.keys(ai ?? {}))
      if (!["enabled", "promptGuidance"].includes(key)) problems.push(`"supplementaryKnowledge" has an unknown field "${key}" (expected enabled, promptGuidance)`);
    if (ai?.promptGuidance !== undefined && !(isText(ai.promptGuidance) && ai.promptGuidance.length <= MAX_GUIDANCE_CHARS))
      problems.push(`supplementaryKnowledge.promptGuidance must be text of at most ${MAX_GUIDANCE_CHARS} characters`);
  }
  for (const key of ["title", "tagline", "topic", "greeting", "placeholder"]) if (!isText(config?.[key])) problems.push(`"${key}" must be text`);
  if (config?.model !== undefined && !isText(config.model)) problems.push(`"model" must be a WebLLM model id`);
  for (const [term, value] of Object.entries(config?.terms ?? {})) {
    if (!(term in DEFAULT_TERMS)) problems.push(`"terms" has an unknown field "${term}" (expected ${Object.keys(DEFAULT_TERMS).join(", ")})`);
    else if (!isText(value)) problems.push(`terms.${term} must be text`);
    else if (["pattern", "amount"].includes(term) && !/^[a-z]\w*\(\w+(, \w+)+\)$/.test(value)) problems.push(`terms.${term} must look like ${DEFAULT_TERMS[term]}`);
  }
  if (!Array.isArray(config?.suggestions) || !config.suggestions.length || !config.suggestions.every(isText)) problems.push(`"suggestions" must be a list of questions`);
  if (!Array.isArray(config?.examples)) return [...problems, `"examples" must be a list`];
  config.examples.forEach((e, i) => {
    if (!isText(e?.question)) problems.push(`examples[${i}] needs a "question"`);
    if (isText(e?.query) === isText(e?.unsupported)) problems.push(`examples[${i}] needs either a "query" or an "unsupported" reason`);
  });
  if (!config.examples.some((e) => isText(e?.query))) problems.push(`"examples" needs at least one example with a "query"`);
  return problems;
}

/** Checks a built dataset's chatbot.json against its facts; throws a list of every problem. */
export async function checkChatbot(dir) {
  const file = path.join(dir, "chatbot.json");
  if (!existsSync(file)) throw new Error("the repository has no chatbot.json");
  let config;
  try {
    config = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`chatbot.json: ${e.message}`);
  }
  const fail = (problems) => {
    if (problems.length) throw new Error(problems.map((p) => `chatbot.json: ${p}`).join("\n"));
  };
  fail(configProblems(config));

  const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8"));
  const db = await createBeingDB();
  await db.load(readFileSync(path.join(dir, manifest.export.file), "utf8"));
  const problems = [];
  for (const [i, { question, query }] of config.examples.entries()) {
    if (query === undefined) continue;
    const { status, response } = await db.query(query);
    const errors = response.errors ?? [response.error];
    if (status !== "ok") problems.push(`examples[${i}] ("${question}"): ${errors.map((e) => e.message).join("; ")}`);
    else if (!response.results.length) problems.push(`examples[${i}] ("${question}"): the query returns no rows`);
  }
  fail(problems);
  const schema = await buildSchema(db);
  for (const term of ["pattern", "amount"]) {
    const name = config.terms?.[term]?.split("(")[0];
    if (name && !schema.names.has(name)) problems.push(`terms.${term} uses ${name}, which is not one of the predicates`);
  }
  fail(problems);
  return { config, manifest, promptChars: buildPrompt(schema, config).chars };
}

export async function build(repository, out, beingdb) {
  if (existsSync(out) && readdirSync(out).length && !existsSync(path.join(out, "data", "manifest.json")))
    throw new Error(`${out} exists and is not a site built by this command; choose an empty or new folder`);
  mkdirSync(path.dirname(out), { recursive: true });
  const staging = mkdtempSync(path.join(path.dirname(out), ".site-"));
  try {
    const data = path.join(staging, "data");
    await buildDataset(repository, data, beingdb);
    const checked = await checkChatbot(data);

    const copy = (from, to) => cpSync(from, path.join(staging, to), { recursive: true });
    copy(path.join(root, "index.html"), "index.html");
    copy(path.join(root, "src"), "src");
    for (const f of RUNTIME_FILES) copy(path.join(runtimeDir, f), `runtime/${f}`);
    copy(path.join(webllmDir, "index.js"), "vendor/web-llm/index.js");
    // GitHub Pages: serve the files as they are, without Jekyll.
    writeFileSync(path.join(staging, ".nojekyll"), "");

    rmSync(out, { recursive: true, force: true });
    renameSync(staging, out);
    return checked;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" } } });
  if (positionals.length !== 1) throw new Error("usage: npm run build -- REPOSITORY [--out DIR]");
  // `npm run` changes into this repository; resolve paths against where it was invoked.
  const here = (p) => path.resolve(process.env.INIT_CWD || ".", p);
  const out = values.out ? here(values.out) : path.join(root, "dist", "site");
  const { config, manifest, promptChars } = await build(here(positionals[0]), out);
  console.log(`${config.title}: ${manifest.id} ${manifest.version}, ${manifest.schema.predicates} predicates, ${manifest.schema.facts} facts`);
  console.log(`  ${config.examples.length} examples checked; model instructions ${promptChars} characters`);
  if (promptChars > PROMPT_WARN_CHARS)
    console.warn("  warning: the model instructions are long, and small models answer worse with long instructions: use fewer examples, or fewer, broader predicates");
  console.log(`  ${out}`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  await main().catch((e) => {
    console.error(`build: ${e.message}`);
    process.exitCode = 1;
  });
