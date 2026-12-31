// node --test: the written answer's prompt and the check that guards it (no model).
import { test } from "node:test";
import assert from "node:assert/strict";
import { answerMessages, answerBlocks, checkAnswer, displayValue, header, ignoredByQuery, phraseAnswer, phraseRecorded, PHRASE_ROWS, recordedLines, recordedSentences, shortList, words } from "../src/answer.js";

const atom = (value) => ({ type: "atom", value });
const response = (variables, rows, extra = {}) => ({
  variables,
  results: rows.map((r) => Object.fromEntries(variables.map((v, i) => [v, atom(r[i])]))),
  total: rows.length,
  hasMore: false,
  truncated: false,
  ...extra,
});
const bbc = response(["Person", "Employer"], [["anna_ridley", "bbc"], ["delia_derbyshire", "bbc"]]);
const q = "Who was employed by the BBC?";
const bbcDsl = "find Person, Employer\nwhere\n  employed_by(Person, Employer)\n  Employer = bbc";

test("shortList reads as English", () => {
  assert.equal(shortList(["A"]), "A");
  assert.equal(shortList(["A", "B", "C"]), "A, B and C");
  assert.equal(shortList(["A", "B", "C"], 2), "A, B and C");
  assert.equal(shortList(["A", "B", "C", "D"], 2), "A, B and 2 more");
});

const hall = {
  kinds: ["interviewed artist", "person"],
  groups: [
    { relation: "created by", position: 1, roles: ["Work", "Artist"], values: ["Vertical", "Time Check"], count: 2 },
    { relation: "collaborated with", position: 0, roles: ["Person", "Collaborator"], values: ["Anna Ridley", "Tony Sinden"], count: 2 },
    { relation: "used equipment", position: 0, roles: ["WorkOrArtist", "Equipment"], values: ["Portapak"], count: 1 },
  ],
};
const written = (text, recorded = hall) =>
  phraseRecorded({ question: "Who is David Hall?", name: "David Hall", lines: recordedLines("David Hall", recorded), topic: "video art", generator: { complete: async () => ({ text, finish: "stop" }) } });

test("recordedLines says which way round each fact goes", () => {
  assert.deepEqual(recordedLines("David Hall", hall).map((l) => l.text), [
    "David Hall | is described as | interviewed artist",
    "Vertical and Time Check | created by | David Hall",
    "David Hall | collaborated with | Anna Ridley and Tony Sinden",
    "David Hall | used equipment | Portapak",
  ]);
});

test("recordedSentences: the same facts without the model", () => {
  assert.equal(
    recordedSentences(recordedLines("David Hall", hall)),
    "David Hall is described as interviewed artist. Vertical and Time Check were created by David Hall. David Hall collaborated with Anna Ridley and Tony Sinden. David Hall used equipment Portapak.",
  );
});

test("phraseRecorded keeps the sentences a single fact supports", async () => {
  const good = "David Hall is an interviewed artist. David Hall made the works Vertical and Time Check. They collaborated with Anna Ridley and Tony Sinden. They used a Portapak.";
  const all = await written(good);
  assert.deepEqual([all.ok, all.text, all.dropped], [true, good, 0]);
  for (const bad of [
    "David Hall collaborated with Anna Ridley on Vertical.",
    "Vertical is a pioneering and thought-provoking work.",
    "They collaborated with Nam June Paik.",
    "They created Time Check in 1975.",
    "They were taught by Anna Ridley.",
  ]) {
    const r = await written(`${good} ${bad}`);
    assert.deepEqual([r.ok, r.text, r.dropped], [true, good, 1], bad);
  }
});

test("phraseRecorded rejects an answer that is mostly unsupported", async () => {
  const r = await written("David Hall was a visionary. Their art changed television for ever. They used a Portapak.");
  assert.equal(r.ok, false);
  assert.match(r.reason, /2 of 3 sentences say more than the facts/);
  assert.equal((await written("")).ok, false);
});

test("phraseRecorded: a fact about someone's work must name the work", async () => {
  const linked = { groups: [{ relation: "uses medium", position: 0, roles: ["WorkOrArtist", "Medium"], values: ["Videotape"], count: 1, subject: "Vertical", link: "work created by David Hall" }] };
  assert.equal((await written("David Hall used Videotape.", linked)).ok, false);
  assert.equal((await written("Vertical, a work created by David Hall, uses the medium Videotape.", linked)).ok, true);
});

test("displayValue humanises atoms", () => {
  assert.equal(displayValue(atom("delia_derbyshire")), "Delia Derbyshire");
  assert.equal(displayValue(atom("bbc")), "BBC");
  assert.equal(displayValue(atom("an_audience_s_new_clothes")), "An Audience's New Clothes");
});

test("answerMessages gives the question, search and facts, and asks for all of a complete result", () => {
  const { messages, complete } = answerMessages(q, bbc, { dsl: bbcDsl });
  assert.equal(complete, true);
  const user = messages.at(-1).content;
  assert.match(user, /Question: Who was employed by the BBC\?/);
  assert.match(user, /Search:\nfind Person, Employer/);
  assert.match(user, /- Person: Anna Ridley; Employer: BBC/);
  assert.match(user, /Mention every one of the 2 above/);
});

test("answerMessages explains the search with the relations it uses", () => {
  const signatures = new Map([["funded_by", "funded_by(Recipient, Funder): Relates a recipient to its funder."], ["created_by", "x"]]);
  const res = response(["Person"], [["mike_stubbs"]]);
  const dsl = "find Person\nwhere\n  funded_by(Person, _)";
  const user = answerMessages("Who funded Peter Donebauer?", res, { dsl, signatures }).messages.at(-1).content;
  assert.match(user, /Search:\nfind Person\nwhere\n  funded_by\(Person, _\)/);
  assert.match(user, /Meaning of its relations:\n- funded_by\(Recipient, Funder\): Relates a recipient to its funder\./);
  assert.doesNotMatch(user, /created_by/);
});

test("answerMessages summarises large results from the first rows", () => {
  const rows = Array.from({ length: 30 }, (_, i) => [`work_${i}`]);
  const { messages, complete } = answerMessages("List the works.", response(["Work"], rows, { total: 137 }));
  assert.equal(complete, false);
  const user = messages.at(-1).content;
  assert.equal(user.split("\n").filter((l) => l.startsWith("- ")).length, PHRASE_ROWS);
  assert.match(user, /Facts \(a sample of 137\):/);
  assert.match(user, /Say that there are 137 in total/);
});

test("checkAnswer accepts a faithful sentence", () => {
  assert.deepEqual(checkAnswer("Anna Ridley and Delia Derbyshire both worked for the BBC.", q, bbc, true, bbcDsl), { ok: true });
  assert.equal(checkAnswer("Two people were employed by the BBC: Anna Ridley and Delia Derbyshire.", q, bbc, true, bbcDsl).ok, true);
});

test("checkAnswer rejects a sentence that leaves out a name", () => {
  const r = checkAnswer("Anna Ridley worked for the BBC.", q, bbc, true, bbcDsl);
  assert.equal(r.ok, false);
  assert.match(r.reason, /leaves out Delia Derbyshire/);
});

test("checkAnswer rejects a sentence that adds a name or number", () => {
  const name = checkAnswer("Anna Ridley, Delia Derbyshire and Peter Donebauer worked for the BBC.", q, bbc, true, bbcDsl);
  assert.equal(name.ok, false);
  assert.match(name.reason, /adds Peter, Donebauer/);
  const year = checkAnswer("Anna Ridley and Delia Derbyshire worked for the BBC in 1975.", q, bbc, true, bbcDsl);
  assert.equal(year.ok, false);
  assert.match(year.reason, /adds 1975/);
});

test("checkAnswer matches values loosely and allows the total count", () => {
  const funders = response(["Funder"], [["british_film_institute_bfi"], ["arts_council"]]);
  const dsl = "find Funder\nwhere\n  funded_by(peter_donebauer, Funder)";
  const ok = checkAnswer("Peter Donebauer was funded by the British Film Institute (BFI) and the Arts Council.", "Who funded Peter Donebauer?", funders, true, dsl);
  assert.deepEqual(ok, { ok: true });
  const rows = Array.from({ length: 25 }, (_, i) => [`work_${i}`]);
  const big = response(["Work"], rows, { total: 137 });
  assert.equal(checkAnswer("There are 137 works, including Work 0 and Work 1.", "List the works.", big, false).ok, true);
});

test("answerBlocks turns a stray Markdown list into paragraphs and items", () => {
  assert.deepEqual(answerBlocks("Two works:\n\n* **Running Time**\n* Split Seconds\nThat is all."), [
    { type: "p", text: "Two works:" },
    { type: "ul", items: ["Running Time", "Split Seconds"] },
    { type: "p", text: "That is all." },
  ]);
});

test("checkAnswer allows names and years from the search itself", () => {
  const works = response(["Work"], [["running_time"], ["split_seconds"]]);
  const dsl = "find Work\nwhere\n  year_created(Work, @1979)";
  assert.equal(checkAnswer("Running Time and Split Seconds were created in 1979.", "Which works?", works, true, dsl).ok, true);
  assert.equal(checkAnswer("Running Time and Split Seconds were created in 1980.", "Which works?", works, true, dsl).ok, false);
  const venues = response(["Venue"], [["herbert_art_gallery_video_show_1970s"], ["de_appel"]]);
  assert.equal(checkAnswer("He performed at the Herbert Art Gallery Video Show 1970s and De Appel.", "Where?", venues, true).ok, true);
});

test("ignoredByQuery finds names and numbers in the question that the search does not use", () => {
  assert.deepEqual(ignoredByQuery("Who funded Peter Donebauer?", "find Person\nwhere\n  funded_by(Person, _)"), ["Peter", "Donebauer"]);
  assert.deepEqual(ignoredByQuery("Who funded Peter Donebauer?", "find F\nwhere\n  funded_by(peter_donebauer, F)"), []);
  assert.deepEqual(ignoredByQuery("Which works were created in 1979?", "find W\nwhere\n  year_created(W, @1979)"), []);
  assert.deepEqual(ignoredByQuery("Which works were created in 1979?", "find W\nwhere\n  year_created(W, @1980)"), ["1979"]);
  assert.deepEqual(ignoredByQuery("Which artists were interviewed for Rewind?", "find A\nwhere\n  interviewed_artist(A)", ["Rewind interview chatbot"]), []);
  assert.deepEqual(ignoredByQuery("Which artists were interviewed for Rewind?", "find A\nwhere\n  interviewed_artist(A)"), ["Rewind"]);
});

const scripted = (...texts) => {
  const calls = [];
  return { calls, complete: async (messages) => (calls.push(messages), { text: texts[calls.length - 1], finish: "stop" }) };
};
const early = response(["Work", "Year"], [["changing", "1973"], ["time_check", "1971"]]);
const earlyDsl = "find Work, Year\nwhere\n  year_created(Work, Year)\n  Year < @1975";

test("phraseAnswer: with several columns the model words the sentence and code fills in the rows", async () => {
  const generator = scripted("These works were made before 1975: [LIST].");
  const r = await phraseAnswer({ question: "Which works were created before 1975, and when?", response: early, generator, dsl: earlyDsl });
  assert.deepEqual([r.ok, r.text, r.complete], [true, "These works were made before 1975: Changing (1973) and Time Check (1971).", true]);
  assert.doesNotMatch(generator.calls[0].at(-1).content, /Time Check/);
});

test("phraseAnswer: an answer that fails the check is worded again around the list", async () => {
  const works = response(["Work"], [["running_time"], ["split_seconds"]]);
  const generator = scripted("Only Running Time was created.", "The works are [LIST].");
  const r = await phraseAnswer({ question: "Which works?", response: works, generator, dsl: "find Work\nwhere\n  work(Work)" });
  assert.deepEqual([r.ok, r.text, r.first], [true, "The works are Running Time and Split Seconds.", "leaves out Split Seconds"]);
});

test("phraseAnswer rejects a sentence without the list, or that adds or names something", async () => {
  for (const text of ["They were made in 1973.", "[LIST] and [LIST].", "Paul McCartney made [LIST].", "Ten works from 1960: [LIST].", "Changing is the first of [LIST]."]) {
    const r = await phraseAnswer({ question: "Which works were created before 1975, and when?", response: early, generator: scripted(text), dsl: earlyDsl });
    assert.equal(r.ok, false, text);
  }
});

test("phraseAnswer: what follows a complete answer is dropped, and a list never follows \"by\"", async () => {
  const year = response(["Year"], [["1968"]], { total: 36, hasMore: true });
  const first = await phraseAnswer({ question: "When was the earliest work created?", response: year, generator: scripted("The earliest work was created in 1968. For example, the first issue of Radio Times came out then."), dsl: "find Year\nwhere\n  year_created(_, Year)\norder by Year ascending\nlimit 1" });
  assert.deepEqual([first.text, first.complete], ["The earliest work was created in 1968.", true]);
  const by = await phraseAnswer({ question: "Which works, and by whom?", response: response(["Work", "Artist"], [["time_check", "david_hall"]].concat([["homing", "mike_stubbs"]])), generator: scripted("These works were created by: [LIST]."), dsl: "find Work, Artist\nwhere\n  created_by(Work, Artist)" });
  assert.equal(by.text, "These works were created: Time Check (David Hall) and Homing (Mike Stubbs).");
});

test("phraseAnswer: rows beyond the query's own limit are not counted as more", async () => {
  const top = response(["Artist", "count(Work)"], [["elsa_stansfield", "24"]], { total: 19, hasMore: true });
  const r = await phraseAnswer({ question: "Which artist created the most works?", response: top, generator: scripted("They made works in Paris.", "The artist with the most works is [LIST]."), dsl: "find Artist, count(Work)\nwhere\n  created_by(Work, Artist)\norder by count(Work) descending\nlimit 1" });
  assert.equal(r.text, "The artist with the most works is Elsa Stansfield (24).");
  assert.equal(r.complete, true);
});

test("phraseAnswer does not word an answer about names the search ignored", async () => {
  const res = response(["Person"], [["mike_stubbs"]]);
  const args = { question: "Who funded Peter Donebauer?", response: res, dsl: "find Person\nwhere\n  funded_by(Person, _)" };
  const good = scripted("These people were funded: [LIST].");
  assert.equal((await phraseAnswer({ ...args, generator: good })).text, "These people were funded: Mike Stubbs.");
  assert.doesNotMatch(JSON.stringify(good.calls), /Donebauer/);
  assert.equal((await phraseAnswer({ ...args, generator: scripted("The funders of Peter Donebauer: [LIST].") })).ok, false);
});

test("checkAnswer rejects an empty answer", () => {
  assert.equal(checkAnswer("  ", q, bbc, true).ok, false);
});

test("aggregate columns read as words in the answer prompt", () => {
  assert.equal(words("avg(Minutes)"), "average minutes");
  assert.equal(header("count(Work)"), "Work count");
  assert.equal(header("min(Year)"), "Minimum year");
  assert.equal(words("WorkTitle"), "work title");
  const res = {
    variables: ["avg(Minutes)"],
    results: [{ "avg(Minutes)": { type: "decimal", value: "18" } }],
    total: 1,
    hasMore: false,
    truncated: false,
  };
  const dsl = "find avg(Minutes)\nwhere\n  duration_minutes(Work, Minutes)";
  const { messages } = answerMessages("What is the average duration of the works?", res, { dsl });
  assert.match(messages.at(-1).content, /- Average minutes: 18/);
  assert.equal(checkAnswer("On average the works last 18 minutes.", "What is the average duration of the works?", res, true, dsl).ok, true);
  assert.equal(checkAnswer("On average the works last 20 minutes.", "What is the average duration of the works?", res, true, dsl).ok, false);
});
