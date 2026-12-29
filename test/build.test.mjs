// The site build, over a dataset invented for this test, and the checks that stop a bad one.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { version as runtime } from "beingdb-wasm";
import { build, checkChatbot, configProblems } from "../scripts/build.mjs";
import { datasetDir, root } from "../scripts/lib/server.mjs";
import { CHATBOT_VERSION } from "../src/version.js";

const commit = (repo) => {
  const identity = ["-c", "user.name=test", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false"];
  for (const args of [["init", "-q"], ["add", "."], ["commit", "-qm", "facts"]]) assert.equal(spawnSync("git", ["-C", repo, ...identity, ...args]).status, 0);
};

test("the version shown on the page is the package's", () => {
  assert.equal(CHATBOT_VERSION, JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version);
});

const found = spawnSync(process.env.BEINGDB || "beingdb", ["--version"], { encoding: "utf8" }).stdout?.trim();
const skip = found === runtime.beingdb ? false : `needs BeingDB ${runtime.beingdb} (found ${found ?? "none"}); set BEINGDB=/path/to/beingdb`;

const CONFIG = {
  title: "Boat chatbot",
  tagline: "Ask about boats",
  topic: "boats and their owners",
  greeting: "Hello!",
  placeholder: "Ask about boats…",
  suggestions: ["Who owns Sea Otter?"],
  examples: [
    { question: "Who owns Grey Heron?", query: "find Owner\nwhere\n  owner(grey_heron, Owner)" },
    { question: "What does Sea Otter cost?", unsupported: "No predicate records prices." },
  ],
};

test("REWIND's chatbot.json is valid for its facts", async () => {
  const { config } = await checkChatbot(datasetDir);
  assert.ok(config.examples.length >= 10);
});

test("chatbot.json problems are listed together", () => {
  assert.deepEqual(configProblems(CONFIG), []);
  const problems = configProblems({ ...CONFIG, title: " ", suggestions: [], examples: [{ question: "Q" }, { question: "Q", query: "x", unsupported: "y" }] });
  assert.equal(problems.length, 4);
  assert.match(problems.join("\n"), /"title" must be text[\s\S]*"suggestions"[\s\S]*examples\[0\] needs either[\s\S]*examples\[1\] needs either/);
  assert.ok(configProblems(null).length > 0);
  assert.match(configProblems({ ...CONFIG, terms: { items: "Boat", amount: "length" } }).join("\n"), /unknown field "items"[\s\S]*terms\.amount must look like/);
});

test("no dataset's names are left in the application", () => {
  const files = ["index.html", ...["answer", "app", "beingdb", "generator", "grammar", "guard", "pipeline", "prompt", "schema", "setup"].map((f) => `src/${f}.js`)];
  for (const f of files) {
    const code = readFileSync(path.join(root, f), "utf8").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(code, /rewind|created_by|critchley|donebauer|bookshop/i, f);
  }
});

describe("site build", { skip }, () => {
  let work, repo, site;
  const configure = (changes) => writeFileSync(path.join(repo, "chatbot.json"), JSON.stringify({ ...CONFIG, ...changes }));

  before(async () => {
    work = mkdtempSync(path.join(tmpdir(), "chatbot-test-"));
    repo = path.join(work, "repo");
    site = path.join(work, "site");
    mkdirSync(path.join(repo, "predicates"), { recursive: true });
    writeFileSync(path.join(repo, "predicates", "owner.pl"), '%! owner(Boat, Owner)\n% Relates a boat to its owner.\nowner(sea_otter, "Ada Quill").\nowner(grey_heron, "Tom Reed").\n');
    writeFileSync(
      path.join(repo, "dataset.json"),
      JSON.stringify({ id: "test-boats", version: "1.0.0", title: "Boats", license: "CC0-1.0", attribution: "Invented", repository: "https://example.org/boats" }),
    );
    configure();
    commit(repo);
    await build(repo, site);
  });
  after(() => rmSync(work, { recursive: true, force: true }));

  test("a site has the page, the runtime, WebLLM and the dataset", () => {
    for (const f of ["index.html", "src/app.js", "runtime/beingdb.js", "runtime/version.js", "runtime/main.bc.wasm.js", "vendor/web-llm/index.js", "data/chatbot.json", "data/manifest.json", "data/test-boats.browser.json"])
      assert.ok(existsSync(path.join(site, f)), f);
  });

  test("the README's guide makes a working chatbot from an empty repository", async () => {
    const readme = readFileSync(path.join(root, "README.md"), "utf8");
    const guide = path.join(work, "guide");
    const files = ["predicates/created_by.pl", "dataset.json", "chatbot.json", ".github/workflows/publish.yml"];
    for (const file of files) {
      const block = readme.split(`\n\`${file}\``)[1]?.match(/```\w+\n([\s\S]*?)```/)?.[1];
      assert.ok(block, `the README shows ${file}`);
      mkdirSync(path.dirname(path.join(guide, file)), { recursive: true });
      writeFileSync(path.join(guide, file), block);
    }
    assert.match(readFileSync(path.join(guide, files[3]), "utf8"), new RegExp(`publish\\.yml@v${CHATBOT_VERSION}\\n`));
    commit(guide);
    const { manifest } = await build(guide, path.join(work, "guide-site"));
    assert.deepEqual([manifest.id, manifest.schema.facts], ["my-facts", 2]);
  });

  test("a failed build leaves the earlier site alone", async () => {
    const before = readFileSync(path.join(site, "data", "chatbot.json"), "utf8");
    configure({ examples: [{ question: "Who?", query: "find X\nwhere\n  captain(X)" }, { question: "Which?", query: "find X\nwhere\n  owner(red_kite, X)" }] });
    await assert.rejects(build(repo, site), /examples\[0\] \("Who\?"\): .*captain[\s\S]*examples\[1\] \("Which\?"\): the query returns no rows/);
    configure();
    assert.equal(readFileSync(path.join(site, "data", "chatbot.json"), "utf8"), before);
    rmSync(path.join(repo, "chatbot.json"));
    await assert.rejects(build(repo, site), /no chatbot\.json/);
    configure();
  });

  test("a folder this command did not write is not replaced", async () => {
    const mine = path.join(work, "mine");
    mkdirSync(mine);
    writeFileSync(path.join(mine, "notes.txt"), "keep");
    await assert.rejects(build(repo, mine), /not a site built by this command/);
    assert.ok(existsSync(path.join(mine, "notes.txt")));
  });
});
