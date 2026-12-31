// When a question gets no answer but names something in the facts: what the facts record about it.
// Uses BeingDB's resolve() and about(), and the declared roles; no language model.
import { displayValue, header, tokens, words } from "./answer.js";
import { related } from "./guard.js";

const MAX_CHOICES = 8;
const MAX_PER_GROUP = 100;
const MAX_QUESTION_CHARS = 500;

const sentence = (s) => s && s[0].toUpperCase() + s.slice(1);

/** The things a question names: [{ literal, name, start, end }]. More than one means the reader has to choose. */
export async function findNamed(db, question) {
  const text = String(question).slice(0, MAX_QUESTION_CHARS);
  const { status, response } = await db.resolve(text, MAX_CHOICES);
  if (status !== "ok") return [];
  const whole = tokens(text).join(" ");
  const isWhole = (m) => tokens(m.text).join(" ") === whole;
  // A single common word, like the "video" in "video art", can be a stored value without being a name.
  const capital = response.mentions.filter((m) => /[\p{Lu}]/u.test(m.text) && (m.start > 0 || tokens(m.text).length > 1 || isWhole(m)));
  const mentions = capital.length ? capital : response.mentions.filter((m) => tokens(m.text).length > 1 || isWhole(m));
  const found = new Map();
  // BeingDB's offsets count UTF-8 bytes.
  const bytes = new TextEncoder().encode(text);
  const position = (offset) => new TextDecoder().decode(bytes.subarray(0, offset)).length;
  for (const m of mentions) {
    const [start, end] = [position(m.start), position(m.end)];
    for (const c of m.candidates) {
      const name = c.label ?? displayValue(c.value);
      const key = name.toLowerCase();
      if (!found.has(key) || found.get(key).facts < c.facts) found.set(key, { literal: c.literal, name, start, end, facts: c.facts });
    }
  }
  return [...found.values()].slice(0, MAX_CHOICES).map(({ facts, ...f }) => f);
}

/** Whether a search that found rows left out every known name in the question, so they answer something else. */
export function missesNames(found, ignored, dsl) {
  const missing = ignored.flatMap(tokens);
  return found.some((f) => tokens(f.name).some((t) => missing.includes(t))) && !found.some((f) => dsl.includes(f.literal));
}

// Seen from the subject, "Funded by"; from the object, "Work created by Kevin Atherton".
function headingFor(predicate, position, roles, name) {
  const relation = words(predicate);
  if (!roles || position === 0) return sentence(relation);
  return /_(at|by|for|from|in|of|on|to|with)$/.test(predicate) ? `${header(roles[0])} ${relation} ${name}` : `${header(roles[0])} (${relation})`;
}

function group({ predicate, position, roles, count, facts, hasMore }, name) {
  const relation = words(predicate);
  const others = (fact) => fact.map((v, i) => ({ text: displayValue(v), role: roles?.[i] })).filter((_, i) => i !== position);
  const pair = facts[0].length === 2;
  const heading = pair ? headingFor(predicate, position, roles, name) : sentence(relation);
  const value = (fact) => {
    if (roles) return pair ? others(fact)[0].text : others(fact).map((o) => `${words(o.role)}: ${o.text}`).join("; ");
    // Without roles, only the whole fact shows which way round it goes.
    return pair ? `${displayValue(fact[0])} ${relation} ${displayValue(fact[1])}` : fact.map(displayValue).join(", ");
  };
  return { predicate, relation, position, roles, whole: !roles || !pair, heading, count, values: [...new Set(facts.map(value))], hasMore, terms: tokens(`${relation} ${roles && pair ? words(roles[1 - position]) : ""}`) };
}

// Words in predicate names that say nothing about the subject of a question.
const VAGUE = new Set(["with", "from", "used", "uses"]);
const askedWords = (question, name) =>
  tokens(question).filter((t) => !tokens(name).includes(t) && !VAGUE.has(t)).map((t) => (t === "media" ? "medium" : t));

/** { name, kinds, groups: [{ heading, count, values, hasMore, relevant }], named }, or null when nothing is recorded. */
export async function describe(db, { literal, name }, question = "") {
  const { status, response } = await db.about(literal, MAX_PER_GROUP);
  if (status !== "ok" || !response.predicates.length) return null;
  const asked = askedWords(question, name);
  const relevant = (g) => g.terms.some((t) => t.length >= 4 && !VAGUE.has(t) && asked.some((a) => related(a, t)));
  const groups = response.predicates
    .filter((g) => g.facts[0].length > 1)
    .map((g) => group(g, name))
    .map((g) => ({ ...g, relevant: relevant(g) }))
    .sort((a, b) => b.relevant - a.relevant || b.count - a.count);
  return {
    name,
    // One-argument predicates say what it is: person(X), interviewed_artist(X).
    kinds: response.predicates.filter((g) => g.facts[0].length === 1).map((g) => words(g.predicate)),
    groups,
    named: [...new Set(response.predicates.flatMap((g) => g.facts.flat().map(displayValue)))],
  };
}

/**
 * What was asked, recorded for things this one made: { link: "work created by Mike Stubbs", items: [{ name, groups }] }, or null.
 */
export async function describeLinked(db, { literal, name }, question) {
  const { status, response } = await db.about(literal, MAX_PER_GROUP);
  if (status !== "ok") return null;
  const asked = askedWords(question, name).join(" ");
  const links = response.predicates.filter((g) => g.position === 1 && g.facts[0].length === 2 && g.roles && g.predicate.endsWith("ed_by"));
  for (const { predicate, roles, facts } of links.sort((a, b) => b.count - a.count)) {
    const items = [];
    for (const [thing] of facts) {
      if (thing.type !== "atom") continue;
      const about = await describe(db, { literal: thing.value, name: displayValue(thing) }, asked);
      const groups = about?.groups.filter((g) => g.relevant && g.predicate !== predicate) ?? [];
      if (groups.length) items.push({ name: about.name, groups });
    }
    if (items.length) return { link: `${words(roles[0])} ${words(predicate)} ${name}`, items };
  }
  return null;
}
