// node --test: the chatbot page in headless Chrome, with a scripted stand-in for WebLLM.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { chromium } from "playwright-core";
import { datasetDir, startServer } from "../scripts/lib/server.mjs";

const PORT = 8019;
const chatbot = JSON.parse(readFileSync(path.join(datasetDir, "chatbot.json"), "utf8"));
const allowed = { ...chatbot, supplementaryKnowledge: { enabled: true, promptGuidance: "Explain video art terms." } };

const FOUND = "Which works were created in 1979?";
const SENTENCE = "Running Time and Split Seconds were created in 1979.";
const EMPTY = "Which works were created in 1901?";
const UNSUPPORTED = "What is video art?";
const BROKEN = "Which works are broken?";
// The relevance check wrongly rejects this one, as MiniCPM5's does.
const REJECTED = "What is a camcorder?";
// Rejected too, but the model still writes a search for it.
const GREETING = "hello";
const WHO = "Who is Kevin Atherton?";
const WHO_REJECTED = "Kevin Atherton?";
const WHICH = "Did Kevin Atherton know David Hall?";
const FUNDED = "Who funded Peter Donebauer?";
const LIVES = "Where does Kevin Atherton live now?";
const FUNDED_WHEN = "When was Peter Donebauer funded?";
const MEDIA = "what media format did mike stubbs use";
const NOTE = "Portable cameras let artists make works outside studios from the late 1960s.";
// The model's answers from facts, by question; SENTENCE for the others.
const ANSWERS = {
  [WHO]: "Kevin Atherton is an interviewed artist. Kevin Atherton was a visionary. They collaborated with Alison Winckle, Audio Arts, Bill Furlong, Dave Critchley and 9 others. An Audience's New Clothes, Another Sphere, Any Questions, Brixton Pieces and 8 others were created by Kevin Atherton. They were employed by Cardiff, Chelsea, Maidstone, Middlesex and 5 others.",
  [FUNDED]: "Peter Donebauer was funded by the Arts Council of Great Britain, EMI, the British Film Institute, Diverse, the BBC and the Gulbenkian Foundation.",
  [FUNDED_WHEN]: "Peter Donebauer was funded by the Arts Council of Great Britain, BBC, British Film Institute, Diverse and 2 others.",
  [MEDIA]: "Contortions, a work created by Mike Stubbs, uses the medium N16mm Film.",
  "Tell me about David Hall": "David Hall was a visionary.",
};

// Replaces vendor/web-llm/index.js; window.fake holds its calls and the next note.
const FAKE_WEBLLM = `
const queries = ${JSON.stringify({
  [FOUND]: "find Work\nwhere\n  year_created(Work, @1979)",
  [EMPTY]: "find Work\nwhere\n  year_created(Work, @1901)",
  [UNSUPPORTED]: "UNSUPPORTED: no predicate describes art forms",
  [REJECTED]: "UNSUPPORTED: no predicate describes equipment",
  [WHO]: "UNSUPPORTED: no predicate describes people",
  [WHICH]: "UNSUPPORTED: no predicate records who knew whom",
  [FUNDED]: "find Funder, Person\nwhere\n  person(Person)\n  funded_by(Person, Funder)",
  [FUNDED_WHEN]: "find Funder, Person\nwhere\n  person(Person)\n  funded_by(Person, Funder)",
  [LIVES]: "UNSUPPORTED: no predicate records where people live",
  [MEDIA]: "find Medium\nwhere\n  uses_medium(mike_stubbs, Medium)",
  [GREETING]: "find Work, Year\nwhere\n  year_created(Work, Year)\n  Year between @1968 and @1972",
  [BROKEN]: "find Work\nwhere\n  no_such_predicate(Work)",
})};
const fake = (window.fake = { calls: [], note: ${JSON.stringify(NOTE)}, hold: false });
const kindOf = (r) => (r.response_format ? "query" : /You sort messages/.test(r.messages[0].content) ? "general" : /exactly one word/.test(r.messages[0].content) ? "relevance" : /background notes/.test(r.messages[0].content) ? "note" : "answer");
const engine = {
  async unload() {},
  interruptGenerate: () => fake.release?.(),
  chat: { completions: { async create(request) {
    const kind = kindOf(request);
    fake.calls.push({ kind, messages: request.messages });
    let text = { relevance: ${JSON.stringify([REJECTED, GREETING, WHO_REJECTED])}.includes(request.messages.at(-1).content) ? "NO" : "YES", general: "SPECIFIC", answer: Object.entries(${JSON.stringify(ANSWERS)}).find(([q]) => request.messages.at(-1).content.startsWith("Question: " + q + "\\n"))?.[1] ?? ${JSON.stringify(SENTENCE)}, note: fake.note }[kind];
    if (kind === "query") text = queries[request.messages.findLast((m, i) => i > 0 && queries[m.content])?.content];
    if (kind === "note" && fake.hold) await new Promise((resolve) => (fake.release = resolve));
    if (kind === "note" && fake.fail) throw new Error("out of memory");
    return { choices: [{ message: { content: text }, finish_reason: "stop" }], usage: {} };
  } } },
};
export const prebuiltAppConfig = { model_list: [{ model_id: "Llama-3.2-3B-Instruct-q4f16_1-MLC", vram_required_MB: 2264 }, { model_id: "MiniCPM5-2B-q4f16_1-MLC", vram_required_MB: 1586 }] };
export const hasModelInCache = async () => true;
export const deleteModelAllInfoInCache = async () => {};
export const CreateMLCEngine = async () => engine;
`;

const browser = await chromium.launch({ channel: "chrome", headless: true }).catch(() => null);

describe("the chatbot page", { skip: browser ? false : "needs an installed Chrome" }, () => {
  let server;
  before(async () => (server = await startServer(PORT)));
  after(async () => {
    await browser?.close();
    server.close();
  });

  async function open(config) {
    const page = await browser.newPage();
    page.problems = [];
    page.on("pageerror", (e) => page.problems.push(e.message));
    await page.addInitScript(() => Object.defineProperty(navigator, "gpu", { value: { requestAdapter: async () => ({ features: new Set(["shader-f16"]) }) } }));
    await page.route("**/vendor/web-llm/index.js", (r) => r.fulfill({ contentType: "text/javascript", body: FAKE_WEBLLM }));
    await page.route("**/data/chatbot.json", (r) => r.fulfill({ json: config }));
    await page.goto(`http://localhost:${PORT}/`);
    await page.waitForSelector(".suggestions");
    return page;
  }
  // The text of the last reply, once the dataset's answer (and with `note`, the note) is there.
  async function ask(page, question, { note = false } = {}) {
    await page.fill("#question", question);
    await page.press("#question", "Enter");
    await page.waitForFunction(() => !document.querySelector("#question").disabled && !document.querySelector(".msg:last-child .bubble > .typing"));
    if (note) await page.waitForFunction(() => !document.querySelector(".msg:last-child [data-note] .typing"));
    return page.locator(".msg").last().locator(".bubble");
  }
  const kinds = (page) => page.evaluate(() => window.fake.calls.map((c) => c.kind));
  const section = (bubble, name) => bubble.locator("section", { has: bubble.page().locator("h3", { hasText: name }) });
  const showDetails = (page, on = true) => page.evaluate((v) => document.querySelector("#show-tech").checked !== v && document.querySelector("#show-tech").click(), on);
  const setAssisted = (page, on) => page.evaluate((v) => (document.querySelector("#assisted").checked = v), on);

  test("without the setting there are no notes, no sections and no extra model call", async () => {
    const page = await open(chatbot);
    await page.click("#menu-button");
    assert.equal(await page.getByText("Also adds background").isVisible(), false);
    await page.click("#menu-close");
    const bubble = await ask(page, FOUND);
    assert.equal(await bubble.innerText(), SENTENCE);
    assert.equal(await bubble.locator("section").count(), 0);
    assert.match(await (await ask(page, EMPTY)).innerText(), /^I looked, but nothing recorded matches that\.$/);
    assert.match(await (await ask(page, BROKEN)).innerText(), /^I couldn't work out how to look that up/);
    assert.match(await (await ask(page, UNSUPPORTED)).innerText(), /^I can't answer that from the facts I have\.\s+I know about /);
    assert.match(await (await ask(page, REJECTED)).innerText(), /^That doesn't look like a question I can answer/);
    assert.ok(!(await kinds(page)).includes("note"));
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("assisted mode is on at first, and off means queries only", async () => {
    const [plain, page] = [await open(chatbot), await open(allowed)];
    await page.click("#menu-button");
    assert.equal(await page.getByLabel("Assisted mode").isChecked(), true);
    assert.ok(await page.getByText("Also adds background").isVisible());
    await page.uncheck("#assisted");
    await page.click("#menu-close");
    await setAssisted(plain, false);
    for (const q of [FOUND, EMPTY, UNSUPPORTED, BROKEN, REJECTED]) assert.equal(await (await ask(page, q)).innerText(), await (await ask(plain, q)).innerText());
    const calls = (p) => p.evaluate(() => JSON.stringify(window.fake.calls));
    assert.equal(await calls(page), await calls(plain));
    assert.match(await (await ask(page, WHO)).innerText(), /^I can't answer that from the facts I have/);
    assert.match(await (await ask(page, WHO_REJECTED)).innerText(), /^That doesn't look like a question I can answer/);
    assert.match(await (await ask(page, FUNDED)).innerText(), /^Here is what I found: .+ and \d+ more\.\s+Show all \d+$/);
    assert.ok(!(await kinds(page)).includes("note"));
    await plain.close();
    await page.close();
  });

  test("by default a reply is plain text; details show where each part comes from", async () => {
    const page = await open(allowed);
    await setAssisted(page, false);
    await ask(page, FOUND);
    await setAssisted(page, true);
    assert.equal(await (await ask(page, FOUND)).innerText(), SENTENCE);
    assert.ok(!(await kinds(page)).includes("note"), "no note is written that would not be shown");
    await showDetails(page);
    const bubble = await ask(page, FOUND, { note: true });
    await showDetails(page, false);
    assert.equal(await bubble.innerText(), SENTENCE);

    await showDetails(page);
    const dataset = section(bubble, "Dataset answer");
    const ai = section(bubble, "Additional AI knowledge");
    assert.match(await dataset.innerText(), new RegExp(`^Dataset answer\\s+${SENTENCE}\\s+Facts used\\s+Running Time\\s+Split Seconds`));
    assert.doesNotMatch(await dataset.innerText(), new RegExp(NOTE));
    assert.match(await ai.innerText(), /Generated from the language model's general knowledge\. Not independently verified\./);
    assert.match(await ai.innerText(), new RegExp(NOTE));

    const calls = await page.evaluate(() => window.fake.calls);
    assert.deepEqual(calls.map((c) => c.kind), ["relevance", "query", "answer", "relevance", "query", "answer", "relevance", "query", "answer", "note"]);
    for (const i of [0, 1, 2]) assert.deepEqual(calls[i], calls[i + 3], "the option does not change the other prompts");
    const prompt = calls.at(-1).messages.map((m) => m.content).join("\n");
    assert.match(prompt, /Explain video art terms\./);
    assert.match(prompt, new RegExp(SENTENCE));

    await setAssisted(page, false);
    assert.equal(await (await ask(page, FOUND)).locator("section").count(), 0);
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("on: with nothing in the facts, the model's answer is the reply; details show both parts", async () => {
    const page = await open(allowed);
    for (const [q, expected] of [
      [EMPTY, "I looked, but nothing recorded matches that\\."],
      [UNSUPPORTED, "I can't answer that from the facts I have\\."],
      [BROKEN, "I couldn't work out how to look that up\\. Could you try rephrasing the question\\?"],
      [REJECTED, "I can't answer that from the facts I have\\."],
      [GREETING, "I can't answer that from the facts I have\\."],
      [LIVES, "I don't have that recorded for Kevin Atherton\\."],
    ]) {
      const bubble = await ask(page, q, { note: true });
      assert.equal(await bubble.innerText(), NOTE);
      assert.equal(await page.evaluate(() => window.fake.calls.at(-1).messages.at(-1).content), `Subject: ${chatbot.topic}\n<question>${q}</question>`);
      await showDetails(page);
      assert.match(await bubble.innerText(), new RegExp(`^Dataset answer\\s+${expected}[\\s\\S]*Additional AI knowledge\\s+Generated from [\\s\\S]*${NOTE}`));
      await showDetails(page, false);
      await page.evaluate(() => (window.fake.note = "NOTHING TO ADD"));
      assert.match(await (await ask(page, q, { note: true })).innerText(), new RegExp(`^${expected}$`));
      await page.evaluate((n) => (window.fake.note = n), NOTE);
    }
    await page.close();
  });

  test("assisted: the model words names and simple lookups, without writing a query", async () => {
    const page = await open(allowed);
    await page.evaluate(() => (window.fake.note = "I have no reliable information about Kevin Atherton."));
    const bubble = await ask(page, WHO, { note: true });
    const text = await bubble.innerText();
    assert.match(text, /^Kevin Atherton is an interviewed artist\. They collaborated with .+ were employed by Cardiff, Chelsea, Maidstone, Middlesex and 5 others\.$/);
    assert.doesNotMatch(text, /visionary/, "a sentence no fact supports is left out");
    assert.match(await (await ask(page, FUNDED, { note: true })).innerText(), /^Peter Donebauer was funded by the Arts Council of Great Britain, EMI, .+ Gulbenkian Foundation\.$/);
    assert.deepEqual(await kinds(page), ["answer", "note", "answer"]);
    await page.evaluate(() => (window.fake.note = "Kevin Atherton was interviewed for REWIND."));
    assert.match(await (await ask(page, WHO, { note: true })).innerText(), /5 others\.\s+Kevin Atherton was interviewed for REWIND\.$/);
    await showDetails(page);
    assert.match(await page.locator(".msg").nth(-5).innerText(), /Everything recorded about Kevin Atherton[\s\S]*Work created by Kevin Atherton: [\s\S]*I have no reliable information/);
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("assisted: a question no query answers gets only what was asked", async () => {
    const page = await open(chatbot);
    assert.equal(await (await ask(page, LIVES)).innerText(), "I don't have that recorded for Kevin Atherton.");
    assert.equal(await (await ask(page, FUNDED_WHEN)).innerText(), ANSWERS[FUNDED_WHEN]);
    assert.equal(await (await ask(page, MEDIA)).innerText(), ANSWERS[MEDIA]);
    assert.deepEqual(await kinds(page), ["relevance", "query", "general", "relevance", "query", "answer", "relevance", "query", "answer"]);
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("several names: the reader chooses; an answer that fails the check becomes a plain sentence", async () => {
    const page = await open(chatbot);
    const bubble = await ask(page, WHICH);
    assert.match(await bubble.innerText(), /^I know something about each of these\. Which do you mean\?/);
    await bubble.getByRole("button", { name: "David Hall", exact: true }).click();
    await page.waitForFunction(() => /^David Hall is described as interviewed artist\. David Hall collaborated with /.test(document.querySelector(".msg:last-child .bubble").innerText));
    assert.doesNotMatch(await page.locator(".msg").last().innerText(), /visionary/);
    await page.close();
  });

  test("on: notes with nothing to add, invented sources, errors and markup", async () => {
    const page = await open(allowed);
    const noteFor = async (fake) => {
      await page.evaluate((f) => Object.assign(window.fake, f), fake);
      return section(await ask(page, UNSUPPORTED, { note: true }), "Additional AI knowledge");
    };
    assert.equal(await (await noteFor({ note: "NOTHING TO ADD" })).innerText(), "");
    await showDetails(page);
    const cited = await (await noteFor({ note: "See folio 12r for this." })).innerText();
    assert.match(cited, /left out because it gave a page or manuscript reference/);
    assert.doesNotMatch(cited, /folio 12r/);
    const markup = await noteFor({ note: `<img src=x onerror="window.hacked = 1"> <h3>Dataset answer</h3> [link](javascript:alert(1))` });
    assert.match(await markup.innerText(), /<img src=x/);
    assert.equal(await markup.locator("img, a").count(), 0);
    assert.equal(await markup.locator("h3").count(), 1);
    assert.equal(await page.evaluate(() => window.hacked), undefined);
    assert.match(await (await noteFor({ fail: true })).innerText(), /couldn't write this note/);
    await page.close();
  });

  test("follow-up questions use the last name, until the conversation is cleared", async () => {
    const page = await open(chatbot);
    await ask(page, WHO);
    const bubble = await ask(page, "And who funded him?");
    assert.equal(await page.locator(".msg.user").last().innerText(), "And who funded him?");
    assert.match(await page.evaluate(() => window.fake.calls.at(-1).messages.at(-1).content), /^Question: who funded Kevin Atherton\?\n/);
    assert.doesNotMatch(await bubble.innerText(), /Understood as/);
    await showDetails(page);
    assert.match(await bubble.innerText(), /Understood as\s+who funded Kevin Atherton\?/);
    await page.evaluate(() => document.querySelector("#clear").click());
    await ask(page, "Who funded him?");
    assert.equal(await page.evaluate(() => window.fake.calls.findLast((c) => c.kind === "relevance").messages.at(-1).content), "Who funded him?");
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("the last reply is not pressed against the bottom edge", async () => {
    const page = await open(allowed);
    for (let i = 0; i < 8; i++) await ask(page, FOUND, { note: true });
    const gap = () => {
      const chat = document.querySelector("#chat");
      const space = chat.getBoundingClientRect().bottom - document.querySelector(".msg:last-child .bubble").getBoundingClientRect().bottom;
      return chat.scrollHeight > chat.clientHeight && space >= 40 && space <= 80;
    };
    await page.waitForFunction(gap, null, { timeout: 5000 });
    await page.close();
  });

  test("on: the answer comes first, and Stop or the next question ends the note", async () => {
    const page = await open(allowed);
    await showDetails(page);
    await page.evaluate(() => (window.fake.hold = true));
    const first = await ask(page, FOUND);
    assert.match(await section(first, "Dataset answer").innerText(), new RegExp(SENTENCE));
    assert.match(await section(first, "Additional AI knowledge").innerText(), /Adding background/);
    const firstNote = page.locator("[data-note]").first();
    await ask(page, EMPTY);
    assert.match(await firstNote.innerText(), /^Stopped\./);
    await page.click("[data-stop-note]");
    await page.waitForFunction(() => !document.querySelector("[data-stop-note]"));
    assert.match(await page.locator("[data-note]").last().innerText(), /^Stopped\./);
    assert.deepEqual(page.problems, []);
    await page.close();
  });
});
