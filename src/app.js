import { setupDatabase, setupModel, modelIsCached, CHAT_MODELS } from "./setup.js";
import { loadConfig } from "./beingdb.js";
import { DEFAULT_MODEL, prebuiltModels } from "./generator.js";
import { ask } from "./pipeline.js";
import { displayValue, words, header, isAggregate, ignoredByQuery, listItems, phraseAnswer, phraseRecorded, recordedLines, recordedSentences, shortList, answerBlocks } from "./answer.js";
import { checkRelevance, ungroundedConstants, usesQuestion, wantsIntroduction } from "./guard.js";
import { factsText, namedIn, supplement, supplementSettings } from "./supplement.js";
import { describe, describeLinked, findNamed, missesNames } from "./about.js";
import { directLookup } from "./direct.js";
import { createConversation } from "./followup.js";
import { isGpuLost } from "./errors.js";
import { CHATBOT_VERSION } from "./version.js";

const $ = (id) => document.getElementById(id);
const log = (msg) => ($("log").textContent += msg + "\n");
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// Everything specific to this chatbot: title, topic, suggestions and the model's worked examples.
const config = await loadConfig().catch((e) => {
  $("state").textContent = `Startup failed: ${e.message}`;
  $("status-pill").textContent = "Error";
  throw e;
});
const onTopic = config.examples.filter((e) => e.query !== undefined).map((e) => e.question);
document.title = config.title;
$("title").textContent = config.title;
$("tagline").textContent = config.tagline;
$("question").placeholder = config.placeholder;
$("logo").textContent = config.title[0].toUpperCase();

// On at every visit: a shared computer must not keep the last visitor's choice.
$("assisted").checked = true;
const supplementary = supplementSettings(config);
document.querySelectorAll("[data-ai-only]").forEach((el) => (el.hidden = !supplementary));

// The exact BeingDB rows, shown in the technical details.
export function resultsTable(res) {
  if (!res.results.length) {
    const why = (res.diagnostics || []).map((d) => `<li>${esc(d.message)}</li>`).join("");
    const verdict = res.provablyEmpty ? `<p class="warn">BeingDB proved this query cannot match:</p>` : "";
    return `<p>0 rows</p>${why ? `${verdict}<ul>${why}</ul>` : ""}`;
  }
  const head = res.variables.map((v) => `<th>${esc(v)}</th>`).join("");
  const rows = res.results
    .map((r) => `<tr>${res.variables.map((v) => `<td>${r[v] ? esc(r[v].value) : "<i>null</i>"}</td>`).join("")}</tr>`)
    .join("");
  const of = res.total !== undefined && res.total !== res.count ? ` of ${res.total}` : "";
  const summary = res.truncated
    ? `<p class="warn">First ${res.count}${of} rows only: BeingDB's row limit cut the result.</p>`
    : res.hasMore
      ? `<p>${res.count}${of} rows (more match beyond the query's limit)</p>`
      : `<p>${res.count}${of} rows</p>`;
  return `${summary}<div class="table-wrap"><table><tr>${head}</tr>${rows}</table></div>`;
}

// Friendly display of BeingDB values lives in answer.js (shared with the model's answer prompt).
const plural = (w) => (w === "person" ? "people" : /[^aeiou]y$/.test(w) ? w.slice(0, -1) + "ies" : /(s|x|ch|sh)$/.test(w) ? w + "es" : w + "s");

const SHOWN = 10;
const moreButton = (n) => (n > SHOWN ? `<button class="more" data-more>Show all ${n}</button>` : "");
const hiddenIf = (i) => (i >= SHOWN ? " hidden data-extra" : "");

// Every row as a list or table.
function factList(res) {
  const n = res.results.length;
  const vars = res.variables;
  let body;
  if (vars.length === 1) {
    body = `<ul>${res.results.map((r, i) => `<li${hiddenIf(i)}>${esc(displayValue(r[vars[0]]))}</li>`).join("")}</ul>`;
  } else {
    const head = vars.map((v) => `<th>${esc(header(v))}</th>`).join("");
    const rows = res.results
      .map((r, i) => `<tr${hiddenIf(i)}>${vars.map((v) => `<td>${esc(displayValue(r[v]))}</td>`).join("")}</tr>`)
      .join("");
    body = `<div class="table-wrap"><table class="answer-table"><tr>${head}</tr>${rows}</table></div>`;
  }
  return `${body}${moreButton(n)}`;
}

// The rows as one sentence, for when the model's own fails the check twice.
function plainSentence(res) {
  const vars = res.variables;
  const { items, max, total } = listItems(res);
  if (vars.length === 1 && isAggregate(vars[0])) return `The ${words(vars[0])} is ${items[0]}.`;
  return `Here is what I found: ${shortList(items, max, total)}.`;
}

// The written answer, with a way to see every row when the text names only some.
function answerHtml(res, phrased) {
  const n = res.results.length;
  const partial = phrased?.ok ? !phrased.complete : n > listItems(res).max;
  return (
    (phrased?.ok ? paragraphs(phrased.text) : `<p>${esc(plainSentence(res))}</p>`) +
    (partial ? `<details class="facts"><summary>Show all ${n}${res.hasMore || res.truncated ? "+" : ""}</summary>${factList(res)}</details>` : "") +
    `<div class="tech"><h4>Facts used</h4>${factList(res)}</div>`
  );
}

const writtenDetails = (phrased) =>
  phrased
    ? `<details${phrased.ok ? "" : " open"}><summary>Written answer: ${phrased.ok ? `<span class="ok">passed the check</span>` : `<span class="warn">${phrased.skipped ? "skipped" : "rejected"} (${esc(phrased.reason)}); showing a plain sentence</span>`} · ${phrased.ms.toFixed(0)} ms</summary>
      ${phrased.first ? `<p>First try: ${esc(phrased.first)}</p>` : ""}<pre>${esc(phrased.messages.at(-1).content)}</pre><pre>${esc(phrased.raw || phrased.text || "(no text)")}</pre></details>`
    : "";

function technicalDetails(run, phrased) {
  const last = run.attempts.at(-1);
  const status = {
    ok: `<span class="ok">Valid: BeingDB executed the query</span>`,
    unsupported: `<span class="warn">The model reports the question cannot be expressed: ${esc(last.reply.reason || "")}</span>`,
    failed: `<span class="bad">No valid query after ${run.repairs} repair attempt(s)</span>`,
  }[run.outcome];
  const attempts = run.attempts
    .map(
      (a, i) =>
        `<p><b>Attempt ${i + 1}</b> (${a.llmMs.toFixed(0)} ms, ${a.usage?.prompt_tokens ?? "?"} prompt / ${a.usage?.completion_tokens ?? "?"} completion tokens)</p>` +
        `<pre>${esc(a.raw)}</pre>` +
        (a.db ? `<p>BeingDB: ${esc(a.db.status)} in ${a.db.ms.toFixed(1)} ms</p>` : "") +
        (a.feedback ? `<pre>${esc(a.feedback)}</pre>` : ""),
    )
    .join("");
  return `<div class="tech">
    <h4>Generated query <span class="muted">(${esc(modelInfo.modelId)})</span></h4>
    <pre>${esc(last.reply.dsl || `(no query) ${last.reply.reason || last.reply.error || ""}`)}</pre>
    <p>${status} · repair attempts: ${run.repairs}</p>
    <p class="muted">LLM: ${run.llmMs.toFixed(0)} ms (${run.attempts.length} call${run.attempts.length > 1 ? "s" : ""}) ·
      BeingDB: ${run.dbMs.toFixed(1)} ms · total: ${run.totalMs.toFixed(0)} ms</p>
    <details${run.repairs > 0 ? " open" : ""}><summary>Attempts and BeingDB feedback</summary>${attempts}</details>
    ${writtenDetails(phrased)}
    ${last.db?.status === "ok" ? `<details><summary>BeingDB rows</summary>${resultsTable(last.db.response)}</details>` : ""}
    ${last.db ? `<details><summary>Raw BeingDB response</summary><pre>${esc(JSON.stringify(last.db.response, null, 2))}</pre></details>` : ""}
  </div>`;
}

const paragraphs = (text) =>
  answerBlocks(text)
    .map((b) => (b.type === "ul" ? `<ul>${b.items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : `<p>${esc(b.text)}</p>`))
    .join("");

// There are no facts to write from here, so these are fixed.
const NO_MATCH = `<p>I looked, but nothing recorded matches that.</p>`;
const NOT_COMPLETED = `<p>I couldn't work out how to look that up. Could you try rephrasing the question?</p>`;
// The model's judgement, which can be wrong, so this doesn't say that the dataset has no answer.
const NOT_COVERED = `<p>I can't answer that from the facts I have.</p>`;
const TOPIC = `<p>I know about ${esc(config.topic)}.</p>`;

function renderRun(run, phrased, withNote) {
  const res = run.attempts.at(-1).db?.response;
  const text =
    run.outcome === "ok"
      ? res.results.length ? answerHtml(res, phrased) : NO_MATCH
      : run.outcome === "unsupported" ? NOT_COVERED + (withNote ? "" : TOPIC) : NOT_COMPLETED;
  return text + technicalDetails(run, phrased);
}

// ---- the optional note from the model's own knowledge ----

const NOTE_STATUS = {
  nothing: () => "The language model had nothing reliable to add.",
  withheld: (r) => `The language model's note was left out because ${r.reason}.`,
  cancelled: () => "Stopped.",
  error: () => "The language model couldn't write this note.",
};

// The model's part shows by default when the facts had nothing (in place of the dataset's part), or to introduce something.
const withNoteSection = (answer, noData, introduces) =>
  `<section class="source${noData ? " tech-only" : ""}" data-answer><h3 class="tech-only">Dataset answer</h3>${answer}</section>
   <section class="source ai-note${noData || introduces ? "" : " tech-only"}"><h3 class="tech-only">Additional AI knowledge</h3><div data-note></div></section>`;

// "I have no reliable information about X" says nothing a reader needs.
const SAYS_NOTHING = /^I have no reliable information\b[^.]*\.?$/i;
const isUseful = (r) => r.status === "ok" && !SAYS_NOTHING.test(r.text);

function renderNote(r) {
  const body =
    r.status === "ok"
      ? `<p class="ai-notice tech-only">Generated from the language model's general knowledge. Not independently verified.</p>` +
        (isUseful(r) ? paragraphs(r.text) : `<div class="tech-only">${paragraphs(r.text)}</div>`)
      : `<p class="muted tech-only">${esc(NOTE_STATUS[r.status](r))}</p>`;
  return `${body}<div class="tech"><h4>Background note <span class="muted">(${esc(modelInfo?.modelId ?? modelId)}, ${r.ms.toFixed(0)} ms, ${esc(r.status)}${r.reason ? `: ${esc(r.reason)}` : ""})</span></h4>
    <details><summary>What the model was asked, and its reply</summary><pre>${esc(r.messages.map((m) => m.content).join("\n\n"))}</pre><pre>${esc(r.raw ?? "(no text)")}</pre></details></div>`;
}

// The note being written, if any. The next question does not wait for it to finish, but stops it.
let note;
async function stopNote() {
  note?.controller.abort();
  await note?.done;
}

function startNote(bubble, { question, facts, named }) {
  const target = bubble.querySelector("[data-note]");
  target.innerHTML = `<p><span class="typing"><span></span><span></span><span></span></span><span class="tech-only">Adding background… <button class="more" data-stop-note>Stop</button></span></p>`;
  const controller = new AbortController();
  const mine = { controller };
  note = mine;
  mine.done = supplement({ question, topic: config.topic, guidance: supplementary.guidance, facts, named, generator, signal: controller.signal })
    .then((r) => {
      log(`Background note: ${r.status}${r.reason ? ` (${r.reason})` : ""} in ${r.ms.toFixed(0)} ms`);
      const chat = $("chat");
      const atEnd = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 150;
      target.innerHTML = renderNote(r);
      if (!isUseful(r)) bubble.querySelector("[data-answer]").classList.remove("tech-only");
      if (atEnd) chat.scrollTop = chat.scrollHeight;
    })
    .catch((e) => {
      log(`Error: ${e.message}`);
      target.innerHTML = gpuLostReply(e);
      setReady(false);
    })
    .finally(() => {
      if (note === mine) note = undefined;
    });
}

function offTopicReply(gate) {
  return `<p>That doesn't look like a question I can answer. I know about ${esc(config.topic)}: try, for example, “${esc(config.suggestions[0])}”</p>${relevanceDetails(gate)}`;
}

const relevanceDetails = (gate) =>
  `<div class="tech"><h4>Relevance check <span class="muted">(${esc(modelInfo.modelId)})</span></h4>
    <p class="muted">The model replied “${esc(gate.text)}” in ${gate.ms.toFixed(0)} ms, so no search was made.</p></div>`;

// The search used names the question never mentions, so the model probably guessed.
function unsureReply(run, names) {
  const res = run.attempts.at(-1).db.response;
  const list = names.map((n) => `“${esc(words(n))}”`).join(", ");
  return `<p>I'm not sure I understood. I looked for ${list}, which your question doesn't mention. Could you rephrase it, naming what you mean?</p>
    ${res.results.length ? `<div class="tech"><h4>What the search found</h4>${factList(res)}</div>` : ""}${technicalDetails(run)}`;
}

// ---- what the dataset records about something a question names ----

const GROUPS_WRITTEN = 5;
const VALUES_SHOWN = 5;

function aboutList({ kinds, groups }) {
  const item = (g) => {
    const value = (v, i) => `<span${i >= VALUES_SHOWN ? " hidden data-extra" : ""}>${i ? ", " : ""}${esc(v)}</span>`;
    const more = g.values.length > VALUES_SHOWN ? ` <button class="more" data-more>Show all ${g.values.length}</button>` : "";
    return `<li><b>${esc(g.heading)}</b>: ${g.values.map(value).join("")}${more}${g.hasMore ? ` <span class="muted">(first ${g.values.length} of ${g.count})</span>` : ""}</li>`;
  };
  return (kinds.length ? `<p>Recorded as: ${esc(kinds.join(", "))}.</p>` : "") + (groups.length ? `<ul>${groups.map(item).join("")}</ul>` : "");
}

// The reply for a question that names something in the facts, or null: { html, facts, named }.
async function aboutReply(question, { introduce = false } = {}) {
  const found = await findNamed(db, question);
  if (!found.length) return null;
  log(`Named in the question: ${found.map((f) => f.literal).join(", ")}`);
  if (found.length > 1) {
    const chips = found.map((f) => `<button class="chip" data-about="${esc(f.literal)}">${esc(f.name)}</button>`).join("");
    return { html: `<p>I know something about each of these. Which do you mean?</p><div class="suggestions">${chips}</div>`, facts: "", named: [] };
  }
  return introduce ? introduction(question, found[0]) : relevantAnswer(question, found[0]);
}

// How many kinds of fact this conversation has already covered, by literal.
let introduced = new Map();

async function introduction(question, choice) {
  const about = await describe(db, choice);
  if (!about) return null;
  const from = /\b(more|else)\b/i.test(question) ? (introduced.get(choice.literal) ?? 0) : 0;
  if (from && from >= about.groups.length)
    return { html: `<p>That's everything I have recorded about ${esc(about.name)}.</p>${everythingDetails(about)}`, facts: "", named: about.named };
  introduced.set(choice.literal, from + GROUPS_WRITTEN);
  const recorded = { kinds: from ? [] : about.kinds, groups: about.groups.slice(from, from + GROUPS_WRITTEN) };
  return { ...(await writeRecorded(question, about, recorded)), introduces: !from };
}

// Only what was asked, for the thing itself or else for the things it made.
async function relevantAnswer(question, choice) {
  const about = await describe(db, choice, question);
  if (!about) return null;
  const groups = about.groups.filter((g) => g.relevant);
  if (groups.length) return writeRecorded(question, about, { groups });
  const linked = await describeLinked(db, choice, question);
  if (!linked && (await wantsIntroduction({ question, name: about.name, generator }))) {
    log("The model reads this as a general question");
    return introduction(question, choice);
  }
  if (!linked) return { html: `<p>I don't have that recorded for ${esc(about.name)}.</p>${everythingDetails(about)}`, facts: "", named: about.named, noData: true };
  const rows = linked.items.flatMap((item) =>
    item.groups.map((g) => ({ ...g, subject: item.name, link: linked.link, heading: `${item.name} (${linked.link}), ${g.heading.toLowerCase()}` })),
  );
  return writeRecorded(question, about, { groups: rows });
}

async function writeRecorded(question, about, recorded) {
  stage = "Writing the answer";
  const lines = recordedLines(about.name, recorded);
  const phrased = await phraseRecorded({ question, name: about.name, lines, generator, topic: config.topic, knownWords: [config.title] });
  log(`Written answer ${phrased.ok ? `accepted, ${phrased.dropped} sentence(s) left out` : `rejected (${phrased.reason})`} in ${phrased.ms.toFixed(0)} ms`);
  const text = phrased.ok ? phrased.text : recordedSentences(lines);
  return {
    html: `${paragraphs(text)}${everythingDetails(about)}<div class="tech">${writtenDetails(phrased)}</div>`,
    facts: text,
    named: about.named,
  };
}

const everythingDetails = (about) => `<div class="tech"><h4>Everything recorded about ${esc(about.name)}</h4>${aboutList(about)}</div>`;

const directDetails = (dsl, response, phrased) =>
  `<div class="tech"><h4>Query <span class="muted">(built without the language model)</span></h4><pre>${esc(dsl)}</pre>${writtenDetails(phrased)}<details><summary>BeingDB rows</summary>${resultsTable(response)}</details></div>`;

// A question simple enough to look up without a query from the model, or null.
async function directReply(question) {
  const direct = await directLookup(db, question);
  if (!direct) return null;
  if (direct.about) return aboutReply(question, { introduce: true });
  const { status, response } = await db.query(direct.dsl);
  if (status !== "ok" || !response.results.length) return null;
  log("Looked up without a query from the language model");
  const phrased = await writeAnswer(question, direct.dsl, response);
  return { html: answerHtml(response, phrased) + directDetails(direct.dsl, response, phrased), facts: factsText(response, phrased), named: namedIn(response), response };
}

async function writeAnswer(question, dsl, response) {
  stage = "Writing the answer";
  const phrased = await phraseAnswer({ question, response, generator, dsl, signatures: schema.signatures, topic: config.topic, knownWords: [config.title] });
  log(`Written answer ${phrased.ok ? "accepted" : `${phrased.skipped ? "skipped" : "rejected"} (${phrased.reason})`} in ${phrased.ms.toFixed(0)} ms`);
  return phrased;
}

// ---- chat UI ----

let generator;
let modelInfo;
let db, schema, prompt;
let conversation;
let samples = [];
let ready = false;
let busy = false;
let loading = false;
let stage = "";

// Saved choices are per page: every GitHub Pages site of an account shares one origin.
const storageKey = (name) => `beingdb-chatbot:${location.pathname}:${name}`;

// The chosen model: ?model= wins, then the last choice made here, then chatbot.json's model.
const MODEL_KEY = storageKey("model");
const knownModel = (id) => !!id && prebuiltModels().some((m) => m.model_id === id);
let modelId = [new URLSearchParams(location.search).get("model"), localStorage.getItem(MODEL_KEY), config.model, DEFAULT_MODEL].find(knownModel);
const modelChoice = (id) => CHAT_MODELS.find((m) => m.id === id) ?? { id, label: id };
const vramGB = (id) => prebuiltModels().find((m) => m.model_id === id).vram_required_MB / 1024;
const downloadText = (id) => (modelChoice(id).downloadGB ? `about ${modelChoice(id).downloadGB} GB` : "a few GB");
const cachedModels = new Set();
let gpuF16 = true;

// Set while a model loads; still set at the next visit if the tab crashed or hung during the load
// (typically a model too large for the GPU), so that model is not loaded automatically again.
const LOADING_KEY = storageKey("loading");

// Browser cache and GPU queries can stall (e.g. after a GPU crash); never let them block the page.
const withTimeout = (promise, ms, fallback, what) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve) => {
      timer = setTimeout(() => {
        log(`${what} did not answer within ${ms / 1000} s; carrying on`);
        resolve(fallback);
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
};
const checkCached = (id) =>
  withTimeout(Promise.resolve().then(() => modelIsCached(id)).catch(() => false), 20000, false, `Cache check for ${id}`);

// Marks the other downloaded models in the picker. Runs once, one query at a time, and only
// while no model is loading, so it never competes with a load for the browser cache.
let checkedOthers = false;
async function checkOtherModels() {
  if (checkedOthers) return;
  checkedOthers = true;
  for (const m of CHAT_MODELS) {
    if (loading) return void (checkedOthers = false);
    if (cachedModels.has(m.id)) continue;
    if (await checkCached(m.id)) cachedModels.add(m.id);
    renderModelPicker();
  }
}

function addMessage(role, html) {
  const msg = document.createElement("div");
  msg.className = `msg ${role}`;
  msg.innerHTML = `${role === "bot" ? `<div class="avatar" aria-hidden="true">${esc($("logo").textContent)}</div>` : ""}<div class="bubble"></div>`;
  const bubble = msg.querySelector(".bubble");
  if (role === "user") bubble.textContent = html;
  else bubble.innerHTML = html;
  $("chat").append(msg);
  msg.scrollIntoView({ block: "end", behavior: "smooth" });
  return bubble;
}

function setStatus(text, pill, cls = "") {
  $("state").textContent = text;
  $("state").className = `state ${cls}`;
  $("status-pill").textContent = pill;
  $("status-pill").className = `pill ${cls}`;
}

function setReady(on) {
  $("question").disabled = !on || busy;
  $("ask").disabled = !on || busy;
  $("model-select").disabled = !navigator.gpu || !db || busy;
  document.querySelectorAll(".chip").forEach((c) => (c.disabled = !on || busy));
}

function pickSamples(k = 4) {
  return [...samples].sort(() => Math.random() - 0.5).slice(0, k);
}

function greet() {
  const chips = pickSamples()
    .map((q) => `<button class="chip" data-question="${esc(q)}">${esc(q)}</button>`)
    .join("");
  addMessage(
    "bot",
    `<p>${esc(config.greeting)}</p>
     <p>Not sure where to start? Try one of these:</p><div class="suggestions">${chips}</div>`,
  );
  setReady(ready);
}

// WebLLM reports blocked or failed downloads in several ways; all mean the weights never arrived.
const looksLikeDownloadFailure = (msg) => /fetch|network|download|cache|status|40[0-9]|50[0-9]|cors|aborted/i.test(msg);

function offerLoad(bubble, intro) {
  bubble.innerHTML = `<p>${intro}</p><p><button class="primary" data-load>Start the chatbot</button></p>
    <p class="muted">This downloads ${esc(modelChoice(modelId).label)} (${downloadText(modelId)}) once; your browser keeps it for next time.
    You can pick a different model from the ☰ menu. Nothing you type leaves your computer.</p>`;
}

function renderModelPicker() {
  const select = $("model-select");
  const ids = CHAT_MODELS.map((m) => m.id);
  if (!ids.includes(modelId)) ids.push(modelId);
  select.innerHTML = ids
    .map((id) => {
      const m = modelChoice(id);
      const needsF16 = prebuiltModels().find((r) => r.model_id === id).required_features?.includes("shader-f16");
      const off = needsF16 && !gpuF16;
      const extra = [m.downloadGB && `${m.downloadGB} GB`, m.note, cachedModels.has(id) && "downloaded", off && "not supported by this GPU"]
        .filter(Boolean)
        .join(", ");
      return `<option value="${esc(id)}"${id === modelId ? " selected" : ""}${off ? " disabled" : ""}>${esc(m.label)}${extra ? ` (${esc(extra)})` : ""}</option>`;
    })
    .join("");
  select.disabled = !navigator.gpu || !db || busy;
  const state = modelInfo?.modelId === modelId ? "Loaded." : cachedModels.has(modelId) ? "Downloaded, not loaded." : "Not downloaded yet.";
  $("model-note").textContent =
    `${state} Download: ${downloadText(modelId)}; needs about ${vramGB(modelId).toFixed(1)} GB of GPU memory. ` +
    `Larger models may answer better but are slower and need more memory.`;
}

async function switchModel(id) {
  if (id === modelId || busy) return renderModelPicker();
  modelId = id;
  localStorage.setItem(MODEL_KEY, id);
  const url = new URL(location.href);
  if (url.searchParams.has("model")) {
    url.searchParams.set("model", id);
    history.replaceState(null, "", url);
  }
  // WebLLM cannot cancel a load in progress (and a stuck one holds the GPU), so start afresh.
  if (loading) {
    localStorage.removeItem(LOADING_KEY);
    return location.reload();
  }
  ready = false;
  setReady(false);
  await stopNote();
  document.querySelectorAll("[data-load]").forEach((b) => b.closest(".msg")?.remove());
  const old = generator;
  generator = modelInfo = undefined;
  if (old) await withTimeout(old.engine.unload().catch((e) => log(`Unload failed: ${e.message}`)), 10000, undefined, "Unloading the previous model");
  setMenu(false);
  const label = esc(modelChoice(id).label);
  const bubble = addMessage("bot", "");
  if (cachedModels.has(id)) loadModel(bubble, true);
  else {
    setStatus(`${modelChoice(id).label} is not downloaded yet.`, "Not started");
    renderModelPicker();
    offerLoad(bubble, `Switching to ${label}. I need to download it first.`);
  }
}

async function loadModel(bubble, switched = false) {
  if (loading) return;
  loading = true;
  const label = modelChoice(modelId).label;
  renderModelPicker();
  bubble.innerHTML = `<p>${switched ? `Switching to ${esc(label)}…` : "Getting ready…"} <span class="muted" data-progress-text></span></p><progress max="1" value="0"></progress>
    <p class="muted" data-stalled hidden>This is taking longer than expected. If it stays stuck, choose a smaller model from the ☰ menu or reload the page.</p>`;
  const bar = bubble.querySelector("progress");
  const progressText = bubble.querySelector("[data-progress-text]");
  setStatus(`Loading ${label}…${cachedModels.has(modelId) ? "" : ` (the first time, this downloads ${downloadText(modelId)})`}`, "Loading…");
  localStorage.setItem(LOADING_KEY, modelId);
  const t0 = performance.now();
  let lastProgress = t0;
  let percent = 0;
  const watchdog = setInterval(() => {
    const now = performance.now();
    progressText.textContent = `${percent}% · ${((now - t0) / 1000).toFixed(0)} s`;
    if (now - lastProgress > 60000 && bubble.querySelector("[data-stalled]")) bubble.querySelector("[data-stalled]").hidden = false;
  }, 1000);
  try {
    ({ generator, info: modelInfo } = await setupModel(log, (p) => {
      bar.value = p.progress;
      percent = Math.round(p.progress * 100);
      lastProgress = performance.now();
      progressText.textContent = `${percent}% · ${((lastProgress - t0) / 1000).toFixed(0)} s`;
      if (bubble.querySelector("[data-stalled]")) bubble.querySelector("[data-stalled]").hidden = true;
    }, {
      recoverErrors: true,
      onRecover: (e, kind) => {
        log(`WebLLM ${kind === "gpu" ? "lost the GPU" : "grammar error"} (${e.message}); ${kind === "gpu" ? "reloading the model" : "resetting the grammar matcher"} and retrying`);
        stage = kind === "gpu" ? "The GPU was reset while the page was idle; reloading the model (about 20 s)" : "Hit a snag, trying again";
      },
    }, modelId));
    window.demo.generator = generator;
    cachedModels.add(modelId);
    gpuF16 = modelInfo.f16 ?? true;
    setStatus(`Ready: ${label} (${modelInfo.modelId}).`, "Ready", "ok");
    ready = true;
    if (switched) {
      bubble.innerHTML = `<p>Now using <b>${esc(label)}</b>. Ask me anything.</p>`;
      setReady(true);
    } else {
      bubble.closest(".msg").remove();
      greet();
    }
    $("question").focus();
    setTimeout(checkOtherModels, 0);
  } catch (e) {
    log(`Model failed: ${e.message}`);
    const why = /WebGPU is not available/.test(e.message)
      ? `The browser isn't offering its GPU to web pages right now. This often happens after the GPU was reset (for example after sleep): quit the browser completely, reopen it and try again. If it persists, check that WebGPU is enabled at chrome://gpu.`
      : looksLikeDownloadFailure(e.message)
        ? `I couldn't download ${esc(label)}. A firewall or proxy may be blocking huggingface.co: try another network.`
        : `I couldn't start ${esc(label)}. It may need more GPU memory than is available: try a smaller model from the ☰ menu.`;
    setStatus(`The model could not be loaded: ${e.message}`, "Error", "bad");
    bubble.innerHTML = `<p>${why}</p><p class="muted">${esc(e.message)}</p><p><button class="primary" data-load>Try again</button></p>`;
  } finally {
    clearInterval(watchdog);
    localStorage.removeItem(LOADING_KEY);
    loading = false;
    renderModelPicker();
  }
}

// A fresh page gets a fresh GPU device; the model comes back from the browser cache.
function gpuLostReply(e) {
  ready = false;
  setStatus("The connection to the GPU was lost: reload the page to continue", "Reload", "bad");
  return (
    `<p>I lost the connection to your computer's graphics processor (GPU). This can happen after the computer sleeps or the page is left idle for a long time.</p>` +
    `<p>Please reload the page to carry on. The model is already downloaded, so it starts again quickly.</p>` +
    `<p><button class="primary" data-reload>Reload page</button></p><p class="muted">${esc(e.message)}</p>`
  );
}

// `choice` is a name picked from several.
async function onAsk(question, choice) {
  question = question.trim();
  if (!question || !ready || busy) return;
  busy = true;
  const assisted = $("assisted").checked;
  const withNote = assisted && !!supplementary;
  setReady(true);
  $("question").value = "";
  autoGrow();
  addMessage("user", question);
  const bubble = addMessage("bot", "");
  const t0 = performance.now();
  stage = "Reading your question";
  const tick = () =>
    (bubble.innerHTML = `<span class="typing"><span></span><span></span><span></span></span>${esc(stage)}… <span class="muted">${((performance.now() - t0) / 1000).toFixed(0)} s</span>`);
  tick();
  const timer = setInterval(tick, 500);
  // The dataset's answer is shown before the model starts on a note.
  let understood = "";
  let answered;
  const show = (dataset, facts = "", named = [], { noData = false, introduces = false } = {}) => {
    clearInterval(timer);
    const answer = dataset + understood;
    // Below other answers the note is only a detail, so it is not written unless details are on.
    const noted = withNote && (noData || introduces || $("show-tech").checked);
    bubble.innerHTML = noted ? withNoteSection(answer, noData, introduces) : answer;
    if (noted) startNote(bubble, { question, facts, named });
  };
  try {
    await stopNote();
    const full = choice ? question : await conversation.understand(question);
    if (full !== question) {
      log(`Understood as: ${full}`);
      understood = `<div class="tech"><h4>Understood as</h4><p>${esc(full)}</p></div>`;
      question = full;
    }
    const direct = choice ? await introduction(question, choice) : assisted && (await directReply(question));
    if (direct) {
      answered = direct.response;
      return show(direct.html, direct.facts, direct.named, direct);
    }
    const gate = await checkRelevance({ question, generator, topic: config.topic, onTopic });
    log(`Relevance check: “${gate.text}”${gate.error ? ` (error: ${gate.error})` : ""} in ${gate.ms.toFixed(0)} ms`);
    // With a note to come, a background question must not be turned away.
    if (!gate.relevant && !withNote) {
      const about = assisted && (await aboutReply(question));
      show(about ? about.html + relevanceDetails(gate) : offTopicReply(gate));
      return;
    }
    stage = "Looking through the facts";
    const run = await ask({
      question, generator, db, schema, prompt,
      onProgress: ({ repair }) => {
        if (repair) stage = "Refining my search";
      },
    });
    // A greeting can still become a search; its results would be nonsense as an answer.
    const unrelated = !gate.relevant && run.outcome === "ok" && !usesQuestion(question, run.attempts.at(-1).reply.dsl);
    if (unrelated) log("The search uses nothing from the question, so its results are not shown");
    const ungrounded = run.outcome === "ok" ? ungroundedConstants(question, run.attempts.at(-1).reply.dsl) : [];
    if (ungrounded.length) log(`Search uses ${ungrounded.join(", ")}, which the question does not mention`);
    const response = run.outcome === "ok" ? run.attempts.at(-1).db.response : undefined;
    const dsl = run.attempts.at(-1).reply.dsl;
    const ignored = assisted && response?.results.length ? ignoredByQuery(question, dsl, [config.title]) : [];
    const missed = ignored.length > 0 && missesNames(await findNamed(db, question), ignored, dsl);
    if (missed) log(`The search does not use ${ignored.join(", ")} from the question, so its results are not shown`);
    if (assisted && (unrelated || ungrounded.length || missed || !response?.results.length)) {
      const about = await aboutReply(question);
      if (about) return show(about.html + technicalDetails(run), about.facts, about.named, about);
    }
    if (unrelated) return show(NOT_COVERED + technicalDetails(run), "", [], { noData: true });
    if (ungrounded.length) return show(unsureReply(run, ungrounded));
    const phrased = response?.results.length ? await writeAnswer(question, dsl, response) : undefined;
    answered = response;
    show(renderRun(run, phrased, withNote), factsText(response, phrased), namedIn(response), { noData: !response?.results.length });
  } catch (e) {
    clearInterval(timer);
    log(`Error: ${e.message}`);
    bubble.innerHTML = isGpuLost(e) ? gpuLostReply(e) : `<p>Sorry, something went wrong: ${esc(e.message)}</p>`;
  } finally {
    clearInterval(timer);
    await conversation.remember(question, answered);
    busy = false;
    setReady(ready);
    bubble.closest(".msg").scrollIntoView({ block: "end", behavior: "smooth" });
    $("question").focus();
  }
}

function autoGrow() {
  const q = $("question");
  q.style.height = "auto";
  q.style.height = `${q.scrollHeight}px`;
}

function setMenu(open) {
  $("menu").hidden = !open;
  $("scrim").hidden = !open;
  $("menu-button").setAttribute("aria-expanded", String(open));
}

$("menu-button").addEventListener("click", () => setMenu($("menu").hidden));
$("menu-close").addEventListener("click", () => setMenu(false));
$("scrim").addEventListener("click", () => setMenu(false));
document.addEventListener("keydown", (e) => e.key === "Escape" && setMenu(false));

const TECH_KEY = storageKey("show-tech");
$("show-tech").checked = localStorage.getItem(TECH_KEY) === "1";
document.body.classList.toggle("show-tech", $("show-tech").checked);
$("show-tech").addEventListener("change", (e) => {
  document.body.classList.toggle("show-tech", e.target.checked);
  localStorage.setItem(TECH_KEY, e.target.checked ? "1" : "0");
});
$("clear").addEventListener("click", () => {
  if (busy || !ready) return;
  note?.controller.abort();
  $("chat").innerHTML = "";
  conversation = createConversation(db);
  greet();
  setMenu(false);
});

$("model-select").addEventListener("change", (e) => switchModel(e.target.value));
$("composer").addEventListener("submit", (e) => {
  e.preventDefault();
  onAsk($("question").value);
});
$("question").addEventListener("input", autoGrow);
$("question").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    onAsk($("question").value);
  }
});
$("chat").addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (chip?.dataset.about && !chip.disabled) return onAsk(`Tell me about ${chip.textContent}`, { literal: chip.dataset.about, name: chip.textContent });
  if (chip && !chip.disabled) return onAsk(chip.dataset.question);
  if (e.target.closest("[data-load]")) return loadModel(e.target.closest(".bubble"), !!$("chat").querySelector(".suggestions"));
  if (e.target.closest("[data-reload]")) return location.reload();
  if (e.target.closest("[data-stop-note]")) return void note?.controller.abort();
  const more = e.target.closest("[data-more]");
  if (more) {
    more.parentElement.querySelectorAll("[data-extra]").forEach((el) => (el.hidden = false));
    more.remove();
  }
});

const startBubble = addMessage("bot", `<span class="typing"><span></span><span></span><span></span></span>Starting up…`);
renderModelPicker();
try {
  let summary, manifest;
  ({ db, schema, prompt, summary, manifest } = await setupDatabase(log, config));
  conversation = createConversation(db);
  $("dataset").innerHTML =
    `<p>Facts: <a href="${esc(manifest.source.repository)}" target="_blank" rel="noopener">${esc(manifest.title)}</a> ${esc(manifest.version)}. ` +
    `${esc(manifest.attribution)} Licence: ${esc(manifest.license)}.</p>` +
    `<p>Versions: chatbot ${esc(CHATBOT_VERSION)}, BeingDB ${esc(db.version.beingdb)}, ` +
    `${esc(manifest.id)} ${esc(manifest.version)} (${esc(manifest.source.commit.slice(0, 7))}${manifest.source.dirty ? ", modified" : ""}).</p>`;
  $("prompt").textContent =
    prompt.messages("<question>").map((m) => `[${m.role}]\n${m.content}`).join("\n\n") +
    `\n\n[decoding grammar]\n${prompt.format.grammar}`;
  // For poking at the pipeline from the devtools console.
  window.demo = { db, schema, prompt, ask };

  samples = config.suggestions;

  const facts = `BeingDB is ready (${summary.predicates} predicates, ${summary.facts.toLocaleString()} facts).`;
  const label = modelChoice(modelId).label;
  const interrupted = localStorage.getItem(LOADING_KEY) === modelId;
  localStorage.removeItem(LOADING_KEY);
  if (navigator.gpu) {
    // Only the chosen model, as before the picker existed: in Safari, extra cache or WebGPU
    // queries running alongside a model load can stall the load. See checkOtherModels().
    startBubble.innerHTML = `<span class="typing"><span></span><span></span><span></span></span>Checking for ${esc(label)}…`;
    if (await checkCached(modelId)) cachedModels.add(modelId);
  }
  renderModelPicker();
  if (!navigator.gpu) {
    setStatus(`${facts} This browser has no WebGPU, so the model cannot run here.`, "Unsupported browser", "bad");
    startBubble.innerHTML = `<p>Sorry, this browser can't run the chatbot: it needs WebGPU. Please use a current Chrome, Edge or Safari on a desktop or laptop.</p>`;
  } else if (interrupted) {
    setStatus(`${facts} ${label} did not finish loading last time.`, "Not started", "bad");
    startBubble.innerHTML = `<p>Last time, ${esc(label)} didn't finish loading. It may need more memory than this device has.</p>
      <p>Pick a smaller model from the ☰ menu, or try again.</p><p><button class="primary" data-load>Try ${esc(label)} again</button></p>`;
  } else if (cachedModels.has(modelId)) {
    loadModel(startBubble);
  } else {
    setStatus(`${facts} ${label} is not downloaded yet.`, "Not started");
    offerLoad(startBubble, esc(config.greeting));
  }
} catch (e) {
  log(`Startup failed: ${e.message}`);
  setStatus(`Startup failed: ${e.message}`, "Error", "bad");
  startBubble.innerHTML = `<p>Sorry, I couldn't start: ${esc(e.message)}</p>`;
}
