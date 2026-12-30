// node --test: what the facts record about something a question names, over real BeingDB (no model).
import { test } from "node:test";
import assert from "node:assert/strict";
import { describe as about, describeLinked, findNamed, missesNames } from "../src/about.js";
import { ignoredByQuery } from "../src/answer.js";
import { chatbot, loadBeingDB } from "../eval/node-beingdb.mjs";
import { loadSuite } from "../eval/scripts/lib/suite.mjs";

const { db } = await loadBeingDB();
const names = async (question) => (await findNamed(db, question)).map((f) => f.name);

test("a name is found however it is typed", async () => {
  for (const q of ["Who is Kevin Atherton?", "who is kevin atherton", "Tell me about Kevin Athertn", "Kevin Atherton", "Where does Kevin Atherton live now?"])
    assert.deepEqual(await names(q), ["Kevin Atherton"], q);
  assert.deepEqual(await names("What do you know about the BBC?"), ["BBC"]);
});

test("common words and unknown names are not taken for names", async () => {
  for (const q of ["What is video art?", "Tell me a joke", "hello", "Who is Marla Venderhoek?", "What is the capital of France?", ""]) assert.deepEqual(await names(q), [], q);
});

test("a name's position is right after accented letters", async () => {
  const question = "Où habite Kevin Atherton?";
  const [{ start, end }] = await findNamed(db, question);
  assert.equal(question.slice(start, end), "Kevin Atherton");
});

test("several matches are all offered", async () => {
  assert.deepEqual(await names("Did Kevin Atherton know David Hall?"), ["Kevin Atherton", "David Hall"]);
  const hall = await names("Tell me about Hall");
  assert.ok(hall.length > 1 && hall.includes("David Hall"));
});

test("facts are grouped under a readable heading, largest groups first", async () => {
  const kevin = await about(db, { literal: "kevin_atherton", name: "Kevin Atherton" });
  assert.ok(kevin.kinds.includes("interviewed artist"));
  const works = kevin.groups.find((g) => g.heading === "Work created by Kevin Atherton");
  assert.equal(works.count, 12);
  assert.ok(works.values.includes("Tape Tape"));
  assert.ok(kevin.groups.some((g) => g.heading === "Educated at" && g.values.includes("Leeds College of Art")));
  const counts = kevin.groups.map((g) => g.count);
  assert.deepEqual(counts, [...counts].sort((a, b) => b - a));
});

test("groups the question asks about come first", async () => {
  const first = async (question) => (await about(db, { literal: "peter_donebauer", name: "Peter Donebauer" }, question)).groups[0].heading;
  assert.equal(await first("Who funded Peter Donebauer?"), "Funded by");
  assert.equal(await first("Where was Peter Donebauer educated?"), "Educated at");
});

test("only what was asked is relevant, and it is looked for in the things someone made", async () => {
  const relevant = async (literal, name, question) => (await about(db, { literal, name }, question)).groups.filter((g) => g.relevant).map((g) => g.heading);
  assert.deepEqual(await relevant("kevin_atherton", "Kevin Atherton", "What media did Kevin Atherton use?"), ["Uses medium"]);
  assert.deepEqual(await relevant("kevin_atherton", "Kevin Atherton", "Where does Kevin Atherton live now?"), []);
  const mike = { literal: "mike_stubbs", name: "Mike Stubbs" };
  const question = "what media format did mike stubbs use";
  assert.deepEqual(await relevant(mike.literal, mike.name, question), []);
  const linked = await describeLinked(db, mike, question);
  assert.equal(linked.link, "work created by Mike Stubbs");
  assert.deepEqual(linked.items.map((i) => [i.name, i.groups.map((g) => g.heading)]), [["Contortions", ["Uses medium"]]]);
  assert.equal(await describeLinked(db, mike, "Where does Mike Stubbs live now?"), null);
});

test("a search that ignores the name in the question does not count as an answer", async () => {
  const misses = async (question, dsl) => missesNames(await findNamed(db, question), ignoredByQuery(question, dsl, [chatbot.title]), dsl);
  assert.equal(await misses("Who funded Peter Donebauer?", "find Funder, Person\nwhere\n  person(Person)\n  funded_by(Person, Funder)"), true);
  assert.equal(await misses("Who funded Peter Donebauer?", "find Funder\nwhere\n  funded_by(peter_donebauer, Funder)"), false);
  const flagged = [];
  for (const q of loadSuite().items) if (q.reference && (await misses(q.question, q.reference))) flagged.push(q.id);
  assert.deepEqual(flagged, [], "no benchmark reference query is flagged");
});

// A stand-in for about() with one group.
const fake = (group) => ({ about: async () => ({ status: "ok", response: { predicates: [{ hasMore: false, count: group.facts.length, ...group }] } }) });
const atoms = (...values) => values.map((value) => ({ type: "atom", value }));

test("without declared roles the whole fact is shown, so its direction is clear", async () => {
  const db = fake({ predicate: "owned_by", position: 1, roles: null, facts: [atoms("sea_otter", "ada_quill")] });
  const [g] = (await about(db, { literal: "ada_quill", name: "Ada Quill" })).groups;
  assert.deepEqual([g.heading, g.values], ["Owned by", ["Sea Otter owned by Ada Quill"]]);
});

test("facts with three values name each of the others", async () => {
  const db = fake({ predicate: "sold", position: 1, roles: ["Seller", "Boat", "Buyer"], facts: [atoms("ada_quill", "sea_otter", "tom_reed")] });
  const [g] = (await about(db, { literal: "sea_otter", name: "Sea Otter" })).groups;
  assert.deepEqual([g.heading, g.values], ["Sold", ["seller: Ada Quill; buyer: Tom Reed"]]);
});

test("nothing recorded gives nothing", async () => {
  assert.equal(await about(db, { literal: "no_such_thing", name: "x" }), null);
});
