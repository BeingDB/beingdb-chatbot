// The grounding check must pass every benchmark question's reference query, and catch made-up names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { queryConstants, ungroundedConstants, relevanceMessages, usesQuestion } from "../src/guard.js";
import { loadSuite } from "../eval/scripts/lib/suite.mjs";

test("reference queries only use names their questions mention", () => {
  const flagged = loadSuite()
    .items.filter((q) => q.reference)
    .map((q) => [q.id, ungroundedConstants(q.question, q.reference)])
    .filter(([, bad]) => bad.length);
  assert.deepEqual(flagged, []);
});

test("a made-up name is flagged", () => {
  const dsl = "find count(Work)\nwhere\n  created_by(Work, david_hall)";
  assert.deepEqual(queryConstants(dsl), ["david_hall"]);
  assert.deepEqual(ungroundedConstants("what is i type some gibberish", dsl), ["david_hall"]);
  assert.deepEqual(ungroundedConstants("How many works did David Hall make?", dsl), []);
});

test("strings in contains are checked, variables and _ are not", () => {
  const dsl = 'find E, T\nwhere\n  exhibition_title(E, T)\n  T contains "video"\n  held_at(E, _)';
  assert.deepEqual(queryConstants(dsl), ["video"]);
  assert.deepEqual(ungroundedConstants("Which exhibitions were about videos?", dsl), []);
  assert.deepEqual(ungroundedConstants("Which exhibitions were about painting?", dsl), ["video"]);
});

test("a search has to share a name, word or number with the question", () => {
  assert.equal(usesQuestion("Where was Elsa Stansfield educated?", "find P\nwhere\n  educated_at(elsa_stansfield, P)"), true);
  assert.equal(usesQuestion("What was made in 1979?", "find W\nwhere\n  year_created(W, @1979)"), true);
  assert.equal(usesQuestion("What was made in the 1970s?", "find W\nwhere\n  year_created(W, Y)\n  Y between @1970 and @1979"), true);
  assert.equal(usesQuestion("hello", "find W, Y\nwhere\n  year_created(W, Y)\n  Y between @1968 and @1972"), false);
  assert.equal(usesQuestion("asdf qwer", "find W\nwhere\n  created_by(W, david_hall)"), false);
  assert.equal(usesQuestion("hello", "find W, A\nwhere\n  created_by(W, A)"), false);
});

test("the relevance prompt mixes the dataset's questions with off-topic ones and ends with the user's message", () => {
  const m = relevanceMessages("hi there", "the REWIND interviews", ["Who created Mandala?", "What did Anna Ridley produce?"]);
  assert.equal(m[0].role, "system");
  assert.match(m[0].content, /the REWIND interviews/);
  const shots = m.slice(1, -1).filter((x) => x.role === "user").map((x) => x.content);
  assert.deepEqual(shots.slice(0, 3), ["Who created Mandala?", "hello", "What did Anna Ridley produce?"]);
  assert.equal(m.filter((x) => x.content === undefined).length, 0);
  assert.deepEqual(m.at(-1), { role: "user", content: "hi there" });
});
