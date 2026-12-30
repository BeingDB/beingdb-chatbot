// Runs the AI background notes over eval/knowledge/questions.json in a real browser and
// writes a sheet for a person to mark. Separate from the query benchmark, and not scored.
//
//   npm run knowledge -- [--model WEBLLM_ID] [--ids d01,r03] [--port 8010]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { root, startServer } from "../../scripts/lib/server.mjs";
import { DEFAULT_MODEL } from "../../src/generator.js";

const { values } = parseArgs({ options: { model: { type: "string", default: DEFAULT_MODEL }, ids: { type: "string" }, port: { type: "string", default: "8010" } } });
const suite = JSON.parse(readFileSync(path.join(root, "eval", "knowledge", "questions.json"), "utf8"));
const wanted = values.ids?.split(",");
const items = suite.questions.filter((q) => !wanted || wanted.includes(q.id));

// Runs in the page: the same model calls, in the same order, as onAsk() in src/app.js with the option on.
async function runOne({ item, profile }) {
  const { generator, db, schema, prompt, ask } = window.demo;
  const [{ checkRelevance, ungroundedConstants, usesQuestion }, { phraseAnswer }, { supplement, factsText, namedIn }, { loadConfig }] = await Promise.all(
    ["guard", "answer", "supplement", "beingdb"].map((m) => import(`/src/${m}.js`)),
  );
  const config = await loadConfig();
  const own = item.profile === "rewind";
  const topic = own ? config.topic : profile.topic;
  const t0 = performance.now();
  let calls = 0;
  let outcome = "unsupported";
  let facts = item.facts ?? "";
  let named = item.named ?? [];
  let dsl, gate;
  if (facts) outcome = "ok";
  if (own) {
    const onTopic = config.examples.filter((e) => e.query !== undefined).map((e) => e.question);
    gate = await checkRelevance({ question: item.question, generator, topic, onTopic });
    const run = await ask({ question: item.question, generator, db, schema, prompt });
    calls += 1 + run.calls.model;
    outcome = run.outcome;
    const last = run.attempts.at(-1);
    dsl = last.reply.dsl;
    const response = outcome === "ok" ? last.db.response : undefined;
    if (response && !gate.relevant && !usesQuestion(item.question, dsl)) outcome = "not shown";
    else if (response && ungroundedConstants(item.question, last.reply.dsl).length) outcome = "unsure";
    else if (response?.results.length) {
      const phrased = await phraseAnswer({ question: item.question, response, generator, dsl: last.reply.dsl, signatures: schema.signatures, topic, knownWords: [config.title] });
      if (!phrased.skipped) calls++;
      facts = factsText(response, phrased);
      named = namedIn(response);
    } else if (response) outcome = "empty";
  }
  const answerMs = performance.now() - t0;
  const note = await supplement({ question: item.question, topic, guidance: profile.guidance, facts, named, generator });
  return {
    id: item.id, outcome, gate: gate?.text, dsl, facts, answerMs, calls,
    note: { status: note.status, reason: note.reason, text: note.text ?? "", raw: note.raw, ms: note.ms, promptTokens: note.usage?.prompt_tokens, completionTokens: note.usage?.completion_tokens },
  };
}

const server = await startServer(Number(values.port));
const profileDir = path.join(os.homedir(), ".cache", "beingdb-webllm", "browser-profiles", "chrome");
mkdirSync(profileDir, { recursive: true });
const context = await chromium.launchPersistentContext(profileDir, { channel: "chrome", headless: false });
const records = [];
try {
  const page = await context.newPage();
  await page.goto(`http://localhost:${values.port}/?model=${values.model}`);
  await page.waitForFunction("window.demo", null, { timeout: 60000 });
  await page.waitForTimeout(1000);
  await page.evaluate(() => document.querySelector("[data-load]")?.click());
  await page.waitForFunction("window.demo.generator", null, { timeout: 900000 });
  for (const item of items) {
    const r = await page.evaluate(runOne, { item, profile: suite.profiles[item.profile] });
    records.push({ ...item, ...r, datasetAnswer: r.facts });
    console.log(`${item.id} ${r.outcome.padEnd(11)} answer ${(r.answerMs / 1000).toFixed(1)} s, note ${(r.note.ms / 1000).toFixed(1)} s ${r.note.status}: ${r.note.text.replace(/\s+/g, " ") || "-"}`);
  }
} finally {
  await context.close();
  server.close();
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const seconds = (ms) => (ms / 1000).toFixed(1);
const dir = path.join(root, "eval", "results", "knowledge", `${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}_${values.model}`);
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, "results.json"), JSON.stringify({ suite: suite.suite, model: values.model, records }, null, 1));
writeFileSync(
  path.join(dir, "review.md"),
  `# AI background notes: ${values.model}\n\nMark each note by hand:\n\n${Object.entries(suite.rubric).map(([k, v]) => `- **${k}**: ${v}`).join("\n")}\n\n` +
    records
      .map(
        (r) =>
          `## ${r.id} (${r.kind}) ${r.question}\n\nLook for: ${r.look}\n\nDataset: ${r.outcome}${r.datasetAnswer ? `: ${r.datasetAnswer.replace(/\n/g, "; ")}` : ""}\n\n` +
          `Note (${r.note.status}${r.note.reason ? `, ${r.note.reason}` : ""}, ${seconds(r.note.ms)} s):\n\n> ${(r.note.text || "-").replace(/\n+/g, "\n> ")}\n\n` +
          `accuracy __  invention __  uncertainty __  separation __\n`,
      )
      .join("\n"),
);
const queried = records.filter((r) => r.profile === "rewind");
if (queried.length) console.log(`\nMedian dataset answer: ${seconds(median(queried.map((r) => r.answerMs)))} s (${median(queried.map((r) => r.calls))} model calls)`);
console.log(`Median note: ${seconds(median(records.map((r) => r.note.ms)))} s more (1 model call)`);
console.log(`Mark the notes in ${path.relative(process.cwd(), path.join(dir, "review.md"))}`);
