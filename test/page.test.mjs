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
const NOTE = "Portable video cameras reached artists in the late 1960s.";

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
const kindOf = (r) => (r.response_format ? "query" : /exactly one word/.test(r.messages[0].content) ? "relevance" : /background notes/.test(r.messages[0].content) ? "note" : "answer");
const engine = {
  async unload() {},
  interruptGenerate: () => fake.release?.(),
  chat: { completions: { async create(request) {
    const kind = kindOf(request);
    fake.calls.push({ kind, messages: request.messages });
    let text = { relevance: ${JSON.stringify([REJECTED, GREETING, WHO_REJECTED])}.includes(request.messages.at(-1).content) ? "NO" : "YES", answer: ${JSON.stringify(SENTENCE)}, note: fake.note }[kind];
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
  const section = (bubble, name) => bubble.locator("section", { has: bubble.page().getByRole("heading", { name }) });

  test("without the setting there are no notes, no sections and no extra model call", async () => {
    const page = await open(chatbot);
    assert.equal(await page.getByText("unverified background").isVisible(), false);
    const bubble = await ask(page, FOUND);
    assert.match(await bubble.innerText(), new RegExp(`^${SENTENCE}`));
    assert.equal(await bubble.locator("section").count(), 0);
    assert.match(await (await ask(page, EMPTY)).innerText(), /^I couldn't find anything in the facts/);
    assert.match(await (await ask(page, BROKEN)).innerText(), /^Sorry, I couldn't work out how to answer that/);
    assert.match(await (await ask(page, UNSUPPORTED)).innerText(), /^Sorry, I can't answer that from the facts I have/);
    assert.match(await (await ask(page, REJECTED)).innerText(), /^That doesn't look like a question I can answer/);
    assert.ok(!(await kinds(page)).includes("note"));
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("assisted mode is on at first, and off means queries only", async () => {
    const [plain, page] = [await open(chatbot), await open(allowed)];
    assert.equal(await page.getByLabel("Assisted mode").isChecked(), true);
    assert.ok(await page.getByText("unverified background").isVisible());
    await page.uncheck("#assisted");
    await plain.uncheck("#assisted");
    for (const q of [FOUND, EMPTY, UNSUPPORTED, BROKEN, REJECTED]) assert.equal(await (await ask(page, q)).innerText(), await (await ask(plain, q)).innerText());
    const calls = (p) => p.evaluate(() => JSON.stringify(window.fake.calls));
    assert.equal(await calls(page), await calls(plain));
    assert.match(await (await ask(page, WHO)).innerText(), /^Sorry, I can't answer that from the facts I have/);
    assert.match(await (await ask(page, WHO_REJECTED)).innerText(), /^That doesn't look like a question I can answer/);
    assert.match(await (await ask(page, FUNDED)).innerText(), /^I found \d+ results:/);
    assert.ok(!(await kinds(page)).includes("note"));
    await plain.close();
    await page.close();
  });

  test("on: a labelled note below an unchanged dataset answer", async () => {
    const page = await open(allowed);
    await page.uncheck("#assisted");
    await ask(page, FOUND);
    await page.check("#assisted");
    const bubble = await ask(page, FOUND, { note: true });
    const dataset = section(bubble, "Dataset answer");
    const ai = section(bubble, "Additional AI knowledge");
    assert.match(await dataset.innerText(), new RegExp(SENTENCE));
    assert.match(await dataset.innerText(), /Show the facts \(2\)/);
    assert.doesNotMatch(await dataset.innerText(), new RegExp(NOTE));
    assert.match(await ai.innerText(), /Generated from the language model's general knowledge\. Not independently verified\./);
    assert.match(await ai.innerText(), new RegExp(NOTE));

    const calls = await page.evaluate(() => window.fake.calls);
    assert.deepEqual(calls.map((c) => c.kind), ["relevance", "query", "answer", "relevance", "query", "answer", "note"]);
    for (const i of [0, 1, 2]) assert.deepEqual(calls[i], calls[i + 3], "the option does not change the other prompts");
    const prompt = calls.at(-1).messages.map((m) => m.content).join("\n");
    assert.match(prompt, /Explain video art terms\./);
    assert.match(prompt, new RegExp(SENTENCE));

    await page.uncheck("#assisted");
    assert.equal(await (await ask(page, FOUND)).locator("section").count(), 0);
    assert.match(await page.locator(".ai-note").first().innerText(), /Not independently verified/);
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("on: empty, unsupported, failed and background questions each say so, apart from the note", async () => {
    const page = await open(allowed);
    for (const [q, expected] of [
      [EMPTY, /No matching information was found in the dataset\. That only means it isn't recorded there/],
      [UNSUPPORTED, /^Dataset answer\s+I couldn't find an answer to this in the dataset\./],
      [BROKEN, /The dataset query could not be completed/],
      [REJECTED, /^Dataset answer\s+I couldn't find an answer to this in the dataset\./],
      [GREETING, /^Dataset answer\s+I couldn't find an answer to this in the dataset\./],
    ]) {
      const bubble = await ask(page, q, { note: true });
      assert.match(await section(bubble, "Dataset answer").innerText(), expected);
      assert.match(await section(bubble, "Additional AI knowledge").innerText(), new RegExp(NOTE));
      assert.equal(await page.evaluate(() => window.fake.calls.at(-1).messages.at(-1).content), `Subject: ${chatbot.topic}\n<question>${q}</question>`);
    }
    await page.close();
  });

  test("assisted: names and simple lookups are answered without a query from the model", async () => {
    const page = await open(allowed);
    const bubble = await ask(page, WHO, { note: true });
    const dataset = section(bubble, "Dataset answer");
    assert.match(await dataset.innerText(), /^Dataset answer\s+Here are the main facts the dataset records about Kevin Atherton:/);
    assert.equal(await dataset.locator("details:visible").count(), 0);
    const works = dataset.locator("li:visible", { hasText: "Work created by" });
    assert.doesNotMatch(await works.innerText(), /Tape Tape/);
    await works.getByRole("button", { name: "Show all 12" }).click();
    assert.match(await works.innerText(), /Tape Tape/);
    assert.match(await section(bubble, "Additional AI knowledge").innerText(), new RegExp(NOTE));
    assert.match(await section(await ask(page, FUNDED, { note: true }), "Dataset answer").innerText(), /I found 6 funders:\s+Arts Council of Great Britain/);
    assert.deepEqual(await kinds(page), ["note", "note"]);
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("assisted: a question no query answers shows only what was asked, and the rest in the technical details", async () => {
    const page = await open(chatbot);
    const reply = await ask(page, LIVES);
    assert.match(await reply.innerText(), /^I don't see that recorded for Kevin Atherton\.$/);
    assert.match(await (await ask(page, FUNDED_WHEN)).innerText(), /^The dataset records this about Peter Donebauer:\s+Funded by: Arts Council of Great Britain[^\n]*$/);
    assert.match(await (await ask(page, MEDIA)).innerText(), /^I don't see that recorded for Mike Stubbs directly, but it is for work created by Mike Stubbs:\s+Contortions, uses medium: [^\n]*16mm Film$/);
    await page.click("#menu-button");
    await page.check("#show-tech");
    assert.match(await reply.innerText(), /Everything recorded about Mike Stubbs[\s\S]*Work created by Mike Stubbs: /);
    assert.deepEqual(await kinds(page), ["relevance", "query", "relevance", "query", "relevance", "query"]);
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  test("several names: the reader chooses, and BeingDB answers without the model", async () => {
    const page = await open(chatbot);
    const bubble = await ask(page, WHICH);
    assert.match(await bubble.innerText(), /Which would you like to see\?/);
    const before = (await kinds(page)).length;
    await bubble.getByRole("button", { name: "David Hall", exact: true }).click();
    await page.waitForFunction(() => /records about David Hall:/.test(document.querySelector(".msg:last-child .bubble").innerText));
    assert.equal((await kinds(page)).length, before);
    await page.close();
  });

  test("on: notes with nothing to add, invented sources, errors and markup", async () => {
    const page = await open(allowed);
    const noteFor = async (fake) => {
      await page.evaluate((f) => Object.assign(window.fake, f), fake);
      return section(await ask(page, UNSUPPORTED, { note: true }), "Additional AI knowledge");
    };
    assert.match(await (await noteFor({ note: "NOTHING TO ADD" })).innerText(), /had nothing reliable to add/);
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

  test("on: the answer comes first, and Stop or the next question ends the note", async () => {
    const page = await open(allowed);
    await page.evaluate(() => (window.fake.hold = true));
    const first = await ask(page, FOUND);
    assert.match(await section(first, "Dataset answer").innerText(), new RegExp(SENTENCE));
    assert.match(await section(first, "Additional AI knowledge").innerText(), /Adding background/);
    const firstNote = page.locator("[data-note]").first();
    await ask(page, EMPTY);
    assert.equal(await firstNote.innerText(), "Stopped.");
    await page.click("[data-stop-note]");
    await page.waitForFunction(() => !document.querySelector("[data-stop-note]"));
    assert.equal(await page.locator("[data-note]").last().innerText(), "Stopped.");
    assert.deepEqual(page.problems, []);
    await page.close();
  });
});
