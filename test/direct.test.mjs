// node --test: questions answered without the model, over real BeingDB.
import { test } from "node:test";
import assert from "node:assert/strict";
import { directLookup } from "../src/direct.js";
import { loadBeingDB } from "../eval/node-beingdb.mjs";
import { loadSuite } from "../eval/scripts/lib/suite.mjs";

const { db } = await loadBeingDB();
const relation = async (question) => (await directLookup(db, question))?.dsl?.split("\n").at(-1).trim() ?? null;
const rows = async (dsl) => {
  const { status, response } = await db.query(dsl);
  assert.equal(status, "ok", dsl);
  return [...new Set(response.results.map((r) => JSON.stringify(response.variables.map((v) => r[v].value))))].sort();
};

test("one name and one relation become a query, the right way round", async () => {
  for (const [question, expected] of [
    ["Who funded Peter Donebauer?", "funded_by(peter_donebauer, Funder)"],
    ["who funded peter donebauer", "funded_by(peter_donebauer, Funder)"],
    ["Who was Peter Donebauer funded by?", "funded_by(peter_donebauer, Funder)"],
    ["Who was funded by the BBC?", "funded_by(Recipient, bbc)"],
    ["Who did the BBC fund?", "funded_by(Recipient, bbc)"],
    ["Where was Elsa Stansfeld educated?", "educated_at(elsa_stansfield, Institution)"],
    ["Which works did Judith Goddard create?", "created_by(Work, judith_goddard)"],
    ["Who created Tape Tape?", "created_by(tape_tape, Artist)"],
  ])
    assert.equal(await relation(question), expected, question);
});

test("anything more is left to the model", async () => {
  for (const question of [
    "Who funded the BBC?",
    "When was Elsa Stansfield educated?",
    "When was Tape Tape created?",
    "How many works did Judith Goddard create?",
    "Which works did Judith Goddard create in 1983?",
    "Which artists funded by the BBC worked with sound?",
    "Which artists did the BBC fund?",
    "Who was not funded by the BBC?",
    "Who was exhibited at the Tate?",
    "Who collaborated with Anna Ridley?",
    "Did Kevin Atherton know David Hall?",
    "Where does Kevin Atherton live now?",
    "hello",
    "",
  ])
    assert.equal(await directLookup(db, question), null, question);
});

test("asking only about a name needs no query", async () => {
  for (const question of ["Who is Kevin Atherton?", "Kevin Atherton", "Tell me about Judith Godard", "What is the Tate?", "What do you know about the BBC?", "Tell me about Hall", "tell more about anna ridley", "whos anna ridley", "I'd like to know more about Anna Ridley please", "Can you give me some background on Anna Ridley?", "anna ridley bio", "What else do you know about Anna Ridley?", "How about Anna Ridley?"])
    assert.deepEqual(await directLookup(db, question), { about: true }, question);
  for (const question of ["What is Kevin Atherton's email address?", "Where is Kevin Atherton?", "How is Kevin Atherton?", "What did Kevin Atherton say?", "What is Kevin Atherton like to work with?"])
    assert.equal(await directLookup(db, question), null, question);
});

test("every benchmark question answered this way gets the reference answer", async () => {
  const answered = [];
  for (const q of loadSuite().items) {
    const direct = await directLookup(db, q.question);
    if (!direct) continue;
    answered.push(q.id);
    assert.ok(direct.dsl && q.reference, `${q.id} should be left to the model`);
    assert.deepEqual(await rows(direct.dsl), await rows(q.reference), q.id);
  }
  console.log(`answered without the model: ${answered.join(", ")}`);
  assert.ok(answered.length >= 5);
});
