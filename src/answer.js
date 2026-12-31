// Turns BeingDB's facts into a short natural-language answer with the language model,
// then checks the sentence against them. The facts stay the source of truth: the page
// falls back to a sentence built from them when the model's fails the check.
// When the search ignores something the question names, it cannot be answering the question,
// and phrasing its facts as an answer misattributes them, so no sentence is written.

// Friendly display of BeingDB values: atoms like `jane_austen` become "Jane Austen".
const SMALL_WORDS = new Set(["a", "an", "and", "at", "by", "for", "in", "of", "on", "or", "the", "to", "with"]);
export function displayValue(cell) {
  if (!cell) return "—";
  if (cell.type !== "atom") return String(cell.value);
  return String(cell.value)
    .split("_")
    .filter(Boolean)
    .map((w, i) =>
      i > 0 && SMALL_WORDS.has(w) ? w : /^[^aeiouy\d]{2,4}$/.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1),
    )
    .join(" ")
    .replace(/ S\b/g, "'s");
}
const AGGREGATE = /^(count|sum|avg|min|max)\((\w+)\)$/;
const AGGREGATE_WORDS = { count: (w) => `${w} count`, sum: (w) => `total ${w}`, avg: (w) => `average ${w}`, min: (w) => `minimum ${w}`, max: (w) => `maximum ${w}` };
export const isAggregate = (variable) => AGGREGATE.test(variable);
// Variable names as words: WorkTitle -> "work title", avg(Minutes) -> "average minutes".
export const words = (variable) => {
  const m = variable.match(AGGREGATE);
  if (m) return AGGREGATE_WORDS[m[1]](words(m[2]));
  return variable.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase();
};
export const header = (variable) => {
  const w = words(variable);
  return w[0].toUpperCase() + w.slice(1);
};

// Results up to this size are phrased in full; larger ones are summarised from the first rows.
export const PHRASE_ROWS = 20;
export const PHRASE_MAX_TOKENS = 256;

const system = (topic) => `You write the answers of a chatbot about ${topic}.
You are given a user's question, the database search that was run for it, what its relations mean, and the facts it found.
Answer in plain, friendly English, in one to three flowing sentences, using only those facts:
no lists, no headings and no Markdown.
Do not add anything that is not in the facts. Do not mention databases, searches, queries, results, rows or facts.
Follow the search and the meaning of its relations; never link a fact to a person or thing that the fact itself does not name.`;

// The predicates a query uses, with their declared roles and descriptions (schema.signatures).
export function relationLines(dsl, signatures) {
  if (!dsl || !signatures) return [];
  const used = [...new Set([...dsl.matchAll(/\b([a-z][a-z0-9_]*)\s*\(/g)].map((m) => m[1]))];
  return used.filter((n) => signatures.has(n)).map((n) => `- ${signatures.get(n)}`);
}

export function answerMessages(question, res, { dsl, signatures, topic = "a set of facts" } = {}) {
  const vars = res.variables;
  const rows = res.results.slice(0, PHRASE_ROWS);
  const total = Math.max(res.total ?? 0, res.results.length);
  const complete = rows.length === total && !res.hasMore && !res.truncated;
  const lines = rows.map((r) => "- " + vars.map((v) => `${header(v)}: ${displayValue(r[v])}`).join("; "));
  const relations = relationLines(dsl, signatures);
  const instruction = complete
    ? `Mention every one of the ${total} above.`
    : `Say that there are ${total}${res.hasMore || res.truncated ? " or more" : ""} in total and name a few of them as examples. ` +
      `Do not say that only some are listed.`;
  const context =
    (dsl ? `Search:\n${dsl.trim()}\n\n` : "") + (relations.length ? `Meaning of its relations:\n${relations.join("\n")}\n\n` : "");
  const heading = complete ? "Facts:" : `Facts (a sample of ${total}${res.hasMore || res.truncated ? "+" : ""}):`;
  return {
    complete,
    messages: [
      { role: "system", content: system(topic) },
      { role: "user", content: `Question: ${question}\n\n${context}${heading}\n${lines.join("\n")}\n\n${instruction}` },
    ],
  };
}

const norm = (s) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’']s\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
export const tokens = (s) => norm(s).split(" ").filter(Boolean);

// A fact value counts as mentioned when all its words appear in the answer,
// so "British Film Institute Bfi" matches "the British Film Institute (BFI)".
const mentions = (answerTokens, value) => tokens(value).every((t) => answerTokens.has(t));

// Rejects answers that leave out a value (complete results only) or name something new:
// a capitalised word or a number, mid-sentence, that is in none of the facts, the question, the search
// and knownWords (the chatbot's own name, for example).
export function checkAnswer(text, question, res, complete, dsl = "", knownWords = []) {
  const answer = String(text ?? "").trim();
  if (!answer) return { ok: false, reason: "empty answer" };
  const values = [...new Set(res.results.slice(0, PHRASE_ROWS).flatMap((r) => res.variables.map((v) => displayValue(r[v]))))];
  const added = addedByAnswer(answer, question, res, values, dsl, knownWords);
  if (added.length) return { ok: false, reason: `adds ${added.join(", ")}` };
  const answerTokens = new Set(tokens(answer));
  const missing = complete ? values.filter((v) => !mentions(answerTokens, v)) : [];
  return missing.length ? { ok: false, reason: `leaves out ${missing.join(", ")}` } : { ok: true };
}

function addedByAnswer(answer, question, res, values, dsl, knownWords) {
  const known = new Set([...values.flatMap(tokens), ...tokens(question), ...tokens(dsl), ...knownWords.flatMap(tokens)]);
  const total = Math.max(res.total ?? 0, res.results.length);
  for (const n of [total, res.results.length, Math.min(res.results.length, PHRASE_ROWS)]) known.add(String(n));
  return addedBy(answer, known);
}

function addedBy(answer, known) {
  const added = [];
  for (const m of answer.matchAll(/(?<=[^.!?:;\s"“(]\s+|\(|")([A-Z][\w’'-]*|\d[\d,.]*\w*)/g)) {
    const t = tokens(m[1]);
    if (t.length && !t.every((w) => known.has(w))) added.push(m[1]);
  }
  for (const m of answer.matchAll(/\b\d[\d,.]*\w*/g)) if (!tokens(m[0]).every((w) => known.has(w))) added.push(m[0]);
  return [...new Set(added)];
}

// Names (capitalised words after the first) and numbers in the question that the search does not use.
export function ignoredByQuery(question, dsl, knownWords = []) {
  const used = new Set([...tokens(dsl ?? ""), ...knownWords.flatMap(tokens)]);
  const named = [...String(question).matchAll(/(?<=\S\s+)[A-Z][\w’'-]*|\d+/g)].map((m) => m[0]);
  return [...new Set(named.filter((w) => !tokens(w).every((t) => used.has(t))))];
}

// The answer as paragraphs and bullet lists, without Markdown emphasis or heading marks,
// in case the model writes a list despite the instructions.
export function answerBlocks(text) {
  const blocks = [];
  for (const raw of String(text).split("\n")) {
    const line = raw.replace(/\*\*|__/g, "").replace(/^#+\s*/, "").trim();
    if (!line) continue;
    const bullet = line.match(/^(?:[*•-]|\d+[.)])\s+(.*)$/);
    if (bullet) {
      if (blocks.at(-1)?.type !== "ul") blocks.push({ type: "ul", items: [] });
      blocks.at(-1).items.push(bullet[1]);
    } else blocks.push({ type: "p", text: line });
  }
  return blocks;
}

/**
 * The answer in the model's words. Results with several columns, and answers that fail the check, are worded
 * around a list that code fills in: the model mixes up which year belongs to which work.
 */
export async function phraseAnswer({ question, response, generator, dsl, signatures, topic, knownWords = [] }) {
  // A search that ignores a name in the question must not be worded as an answer about that name.
  const asked = ignoredByQuery(question, dsl, knownWords).length ? "What did this search find?" : question;
  let ms = 0;
  let problem;
  if (asked === question && (response.variables.length === 1 || response.results.length === 1)) {
    const { messages, complete } = answerMessages(question, asAsked(response), { dsl, signatures, topic });
    // Trimmed before the check, so that padding does not spoil a good first sentence.
    const free = await write(generator, messages, (text) => checkAnswer(withoutPadding(text, response), question, response, complete, dsl, knownWords));
    if (free.ok) return { ...free, raw: free.text, text: withoutPadding(free.text, response), complete };
    ({ ms, reason: problem } = free);
  }
  const { items, max, total } = listItems(response);
  const listed = await write(generator, listMessages(asked, response, { dsl, topic }), (text) => checkListed(text, asked, response, dsl, knownWords));
  const result = { ...listed, ms: ms + listed.ms, complete: items.length === total && total <= max, first: problem };
  const worded = response.variables.length > 1 ? listed.text.replace(DANGLING, `: ${LIST}`) : listed.text;
  return listed.ok ? { ...result, raw: listed.text, text: worded.replace(LIST, () => shortList(items, max, total)) } : result;
}

const LIST = "[LIST]";
// "created by: Time Check (David Hall)" would make the work the creator.
const DANGLING = /(?:,\s+(?:created|made))?\s+(?:by|at|in|with|from|for|to)\s*:?\s*\[LIST\]/;
const LISTED_ROWS = 10;
const LISTED_WIDE_ROWS = 6;

// Once every value has been named, further sentences are where a small model invents.
function withoutPadding(text, res) {
  const values = res.results.flatMap((r) => res.variables.map((v) => displayValue(r[v])));
  let said = "";
  for (const s of sentences(text)) {
    said += s;
    const all = new Set(tokens(said));
    if (values.every((v) => mentions(all, v))) break;
  }
  return said.trim();
}

// Rows beyond the query's own limit were not asked for; rows cut by BeingDB's limit were.
const asAsked = (res) => (res.truncated ? res : { ...res, total: res.results.length, hasMore: false });

/** The rows in words, "Time Check (1971)", how many to name, and how many there are. */
export function listItems(res) {
  const items = res.results.map((r) => {
    const [first, ...rest] = res.variables.map((v) => displayValue(r[v]));
    return rest.length ? `${first} (${rest.join(", ")})` : first;
  });
  return { items, max: res.variables.length > 1 ? LISTED_WIDE_ROWS : LISTED_ROWS, total: Math.max(asAsked(res).total ?? 0, items.length) };
}

// Worked examples on a subject no dataset is likely to have.
const LIST_EXAMPLES = [
  ["Which openings did Ana Ruiz play, and when?", "opening (year)", `Ana Ruiz played these openings: ${LIST}.`],
  ["Who beat Tobin Arkwell?", "player", `Tobin Arkwell was beaten by ${LIST}.`],
  ["How many games did each player win?", "player (game count)", `This is how many games each player won: ${LIST}.`],
  ["How many games did Ana Ruiz win?", "game count", `Ana Ruiz won ${LIST} games.`],
  ["Which openings were played in 1994, and by whom?", "opening (player)", `These openings were played in 1994: ${LIST}.`],
  ["What did this search find?", "club (city)", `These are chess clubs and their cities: ${LIST}.`],
];

export function listMessages(question, res, { dsl, topic }) {
  const [first, ...rest] = res.variables.map(words);
  const request = (q, items, search) => `Question: ${q}\n${search ? `Search:\n${search.trim()}\n` : ""}Items: ${items}`;
  return [
    {
      role: "system",
      content:
        `You word the answers of a chatbot about ${topic}. The items that answer the question have been found, and replace ${LIST} in your reply.\n` +
        `Reply with one plain, friendly sentence that answers the question and contains ${LIST} exactly once. ` +
        `Do not name, count or describe the items yourself, and do not mention databases or searches.`,
    },
    ...LIST_EXAMPLES.flatMap(([q, items, a]) => [{ role: "user", content: request(q, items) }, { role: "assistant", content: a }]),
    { role: "user", content: request(question, rest.length ? `${first} (${rest.join(", ")})` : first, dsl) },
  ];
}

function checkListed(text, question, res, dsl, knownWords) {
  const parts = text.split(LIST);
  if (parts.length !== 2) return { ok: false, reason: `has ${parts.length - 1} lists` };
  const around = parts.join(" ");
  const known = new Set([question, dsl ?? "", ...knownWords].flatMap(tokens));
  const added = addedBy(around, known);
  if (added.length) return { ok: false, reason: `adds ${added.join(", ")}` };
  const said = ` ${tokens(around).join(" ")} `;
  const named = res.results.flatMap((r) => res.variables.map((v) => tokens(displayValue(r[v])))).find((t) => t.length && said.includes(` ${t.join(" ")} `) && !t.every((w) => known.has(w)));
  return named ? { ok: false, reason: `names ${named.join(" ")} outside the list` } : { ok: true };
}

async function write(generator, messages, check) {
  const t = performance.now();
  try {
    const gen = await generator.complete(messages, undefined, { temperature: 0, maxTokens: PHRASE_MAX_TOKENS });
    const text = (gen.text ?? "").trim();
    const verdict = gen.finish === "length" ? { ok: false, reason: "answer was cut off" } : check(text);
    return { text, ...verdict, messages, ms: performance.now() - t, usage: gen.usage };
  } catch (e) {
    return { text: "", ok: false, reason: `model error: ${e.message}`, messages, ms: performance.now() - t };
  }
}

const RECORDED_VALUES = 4;

export const sentences = (text) => text.match(/[^.!?]+(?:[.!?]+(?![\s"”’)]|$)[^.!?]*)*[.!?]*["”’)]*\s*/g) ?? [];

/** What is recorded about one thing (describe() in about.js), a line for each kind of fact: { text, relation, values, subject, roles }. */
export function recordedLines(name, { kinds = [], groups }) {
  const telling = kinds.filter((k) => k !== "person");
  const lines = telling.length ? [{ text: `${name} | is described as | ${shortList(telling)}`, relation: "", values: telling }] : [];
  for (const { relation, position, values, count, subject, link, roles, whole } of groups) {
    const shown = values.slice(0, values.length === RECORDED_VALUES + 1 ? RECORDED_VALUES + 1 : RECORDED_VALUES);
    const list = shortList(values, RECORDED_VALUES, Math.max(count, values.length));
    const about = subject ? `${subject} (${link})` : name;
    const text = whole ? shown.join("; ") : position === 0 ? `${about} | ${relation} | ${list}` : `${list} | ${relation} | ${about}`;
    lines.push({ text, relation, values: shown, subject, roles });
  }
  return lines;
}

/** The same facts as plain sentences, for when the model's fail the check. */
export const recordedSentences = (lines) =>
  lines
    .map(({ text }) => {
      const [subject, relation, object] = text.split(" | ");
      if (!object) return `${text}.`;
      const were = /ed by$/.test(relation) ? (/ and /.test(subject) ? "were " : "was ") : "";
      return `${subject} ${were}${relation} ${object}.`;
    })
    .join(" ");

// Worked example on a subject no dataset is likely to have.
const EXAMPLE = {
  lines: ["Ada Quill | is described as | boatbuilder and person", "Sea Otter, Grey Heron and 4 more | built by | Ada Quill", "Ada Quill | trained at | Port Ellis Yard"],
  answer: "Ada Quill is a boatbuilder. Sea Otter, Grey Heron and 4 others were built by Ada Quill. They trained at Port Ellis Yard.",
};

const recordedRequest = (question, name, lines) => `Question: ${question}\n\nFacts about ${name}:\n${lines.map((l) => `- ${l}`).join("\n")}`;

export const recordedMessages = ({ question, name, lines, topic }) => [
  {
    role: "system",
    content:
      `You turn facts into plain English for a chatbot about ${topic}.\n` +
      `Write one short sentence for each fact, in the same order, as one paragraph: no lists, no headings and no Markdown.\n` +
      `Each sentence says only what its own fact says, using the fact's own words for the relation. ` +
      `Never join two facts in one sentence, and never add descriptions, opinions, reasons or anything else you know.\n` +
      `If a fact is about something ${name} made, name that thing.\n` +
      `Use the name or "they", never "he" or "she".`,
  },
  { role: "user", content: recordedRequest("Who is Ada Quill?", "Ada Quill", EXAMPLE.lines) },
  { role: "assistant", content: EXAMPLE.answer },
  { role: "user", content: recordedRequest(question, name, lines.map((l) => l.text)) },
];

// Words a sentence may add to its fact without adding a claim.
const GLUE = new Set(
  ("also among another been both described each have including known like made many more most named other others several some such than that their them there " +
    "these they this total were what when where which while with work worked working works").split(" "),
);
const SAME = { made: "creat", make: "creat", makes: "creat", uses: "use", used: "use", using: "use" };
const stem = (w) => SAME[w] ?? (w.length > 4 ? w.replace(/(?:ions?|ing|ed|es|s|e)$/, "") : w);

// Whether one fact supports the whole sentence: its values, its relation and its wording.
function supported(sentence, lines, known) {
  const said = new Set(tokens(sentence));
  const stems = new Set([...said].map(stem));
  const named = lines.flatMap((l) => l.values).filter((v) => mentions(said, v));
  if (!named.length || addedBy(` ${sentence}`, known).length) return false;
  return lines.some((l) => {
    if (!named.every((v) => l.values.includes(v))) return false;
    if (l.subject && !mentions(said, l.subject)) return false;
    const relation = tokens(l.relation).filter((t) => t.length >= 4);
    if (relation.length && !relation.some((t) => stems.has(stem(t)))) return false;
    const own = new Set(tokens(`${l.text} ${(l.roles ?? []).map(words).join(" ")}`).map(stem));
    return [...said].every((t) => t.length < 4 || GLUE.has(t) || own.has(stem(t)));
  });
}

/** The model's sentences about recorded facts, without those that no single fact supports. */
export async function phraseRecorded({ question, name, lines, generator, topic, knownWords = [] }) {
  const known = new Set([question, name, ...lines.map((l) => l.text), ...knownWords].flatMap(tokens));
  const result = await write(generator, recordedMessages({ question, name, lines, topic }), (text) => (text ? { ok: true } : { ok: false, reason: "empty answer" }));
  if (!result.ok) return result;
  const all = sentences(result.text);
  const kept = all.filter((s) => supported(s, lines, known));
  const dropped = all.length - kept.length;
  if (kept.length < lines.length / 2) return { ...result, ok: false, reason: `${dropped} of ${all.length} sentences say more than the facts` };
  return { ...result, raw: result.text, text: kept.join("").trim(), dropped };
}

/** "A, B and C", or "A, B and 5 more". */
export function shortList(items, max = 10, total = items.length) {
  // "and 1 more" is no shorter than the item itself.
  const shown = items.slice(0, items.length === max + 1 ? max + 1 : max);
  const rest = total - shown.length;
  if (rest > 0) return `${shown.join(", ")} and ${rest} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : shown.join("");
}
