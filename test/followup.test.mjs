// node --test: follow-up questions, over real BeingDB (no model).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createConversation } from "../src/followup.js";
import { directLookup } from "../src/direct.js";
import { loadBeingDB } from "../eval/node-beingdb.mjs";
import { loadSuite } from "../eval/scripts/lib/suite.mjs";

const { db } = await loadBeingDB();
const atom = (value) => ({ type: "atom", value });
const oneRow = (row) => ({ results: [row] });

// What `question` is understood as after the earlier questions, each with the rows that answered it.
async function after(earlier, question) {
  const conversation = createConversation(db);
  for (const [q, response] of earlier) await conversation.remember(await conversation.understand(q), response);
  return conversation.understand(question);
}
const mike = [["Who is Mike Stubbs?"]];

test("pronouns stand for the person last asked about", async () => {
  for (const [question, expected] of [
    ["What did he make?", "What did Mike Stubbs make?"],
    ["what did he make", "what did Mike Stubbs make"],
    ["Who funded him?", "Who funded Mike Stubbs?"],
    ["And where was he educated?", "where was Mike Stubbs educated?"],
    ["Who were his collaborators?", "Who were Mike Stubbs's collaborators?"],
    ["Who funded her?", "Who funded Mike Stubbs?"],
    ["What are her works?", "What are Mike Stubbs's works?"],
    ["What did they make with their friends?", "What did Mike Stubbs make with Mike Stubbs's friends?"],
    ["Did he know David Hall?", "Did Mike Stubbs know David Hall?"],
    ["Tell me about their works", "Tell me about Mike Stubbs's works"],
    ["Which works did they create?", "Which works did Mike Stubbs create?"],
    ["Who funded them?", "Who funded Mike Stubbs?"],
  ])
    assert.equal(await after(mike, question), expected, question);
});

test("a question that stands on its own is not changed", async () => {
  for (const question of ["Who is David Hall?", "What did David Hall make, and who funded him?", "Is it true that video art began in 1965?", "What is it?", "Which artists wrote about their teachers?", "Do artists own a work after they sell it?", "Which works were created in 1979?", "What is video art?", "hello", ""])
    assert.equal(await after(mike, question), question, question);
  assert.equal(await after([], "What did he make?"), "What did he make?");
});

test("the subject lasts until another is named", async () => {
  assert.equal(await after([...mike, ["What did he make?"], ["What is video art?"]], "Who funded him?"), "Who funded Mike Stubbs?");
  assert.equal(await after([...mike, ["Who is Judith Goddard?"]], "What did she make?"), "What did Judith Goddard make?");
  assert.equal(await after([...mike, ["Did Kevin Atherton know David Hall?"]], "What did he make?"), "What did he make?", "two names: unclear which");
});

test("people and things are told apart, and a single answer can be meant", async () => {
  const tape = [["Who created Tape Tape?", oneRow({ Artist: atom("kevin_atherton") })]];
  assert.equal(await after(tape, "What else did he make?"), "What else did Kevin Atherton make?");
  assert.equal(await after(tape, "When was it made?"), "When was Tape Tape made?");
  assert.equal(await after([...tape, ["What else did he make?"]], "When was it made?"), "When was Tape Tape made?");
  assert.equal(await after([...mike, ["What is the Tate?"]], "What did he make?"), "What did Mike Stubbs make?");
  const most = [["Which artist created the most works?", oneRow({ Artist: atom("elsa_stansfield"), "count(Work)": { type: "integer", value: 24 } })]];
  assert.equal(await after(most, "Where was she educated?"), "Where was Elsa Stansfield educated?");
  assert.equal(await after([["Who employed Delia Derbyshire?", oneRow({ Employer: atom("bbc") })]], "What did she make?"), "What did Delia Derbyshire make?");
});

test("\"what about\" repeats the last question for another name", async () => {
  const funded = [["Who funded Peter Donebauer?"]];
  assert.equal(await after(funded, "What about David Hall?"), "Who funded David Hall?");
  assert.equal(await after([...funded, ["What about David Hall?"]], "and Mike Stubbs?"), "Who funded Mike Stubbs?");
  assert.equal(await after([], "What about David Hall?"), "What about David Hall?");
});

test("\"tell me more\" means the last subject", async () => {
  for (const question of ["Tell me more", "tell me more please", "More", "What else?", "What else do you know?", "Go on"]) assert.equal(await after(mike, question), "Tell me more about Mike Stubbs", question);
  assert.equal(await after(mike, "tell me more about him"), "tell me more about Mike Stubbs");
  assert.equal(await after([], "Tell me more"), "Tell me more");
  assert.equal(await after(mike, "Which works are more than 10 minutes long?"), "Which works are more than 10 minutes long?");
});

test("follow-ups can be looked up without the model", async () => {
  const last = async (earlier, question) => (await directLookup(db, await after(earlier, question)))?.dsl?.split("\n").at(-1).trim() ?? null;
  assert.equal(await last(mike, "What did he make?"), "created_by(Work, mike_stubbs)");
  assert.equal(await last(mike, "What else did he make?"), "created_by(Work, mike_stubbs)");
  assert.equal(await last(mike, "Who funded him?"), "funded_by(mike_stubbs, Funder)");
  assert.equal(await last(mike, "And where was he educated?"), "educated_at(mike_stubbs, Institution)");
  assert.equal(await last(mike, "Who did he collaborate with?"), "collaborated_with(mike_stubbs, Collaborator)");
  assert.equal(await last(mike, "Who were his collaborators?"), "collaborated_with(mike_stubbs, Collaborator)");
  assert.equal(await last([["What is Tape Tape?"]], "Who made it?"), "created_by(tape_tape, Artist)");
});

test("no benchmark question is changed by the one before it", async () => {
  const conversation = createConversation(db);
  for (const { id, question } of loadSuite().items) {
    assert.equal(await conversation.understand(question), question, id);
    await conversation.remember(question);
  }
});
