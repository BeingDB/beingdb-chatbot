// Questions simple enough to answer without the model: one known name and one relation, nothing else.
// Any word this doesn't recognise leaves the question to the model.
import { tokens, words } from "./answer.js";
import { findNamed } from "./about.js";

const FILLERS = new Set(["the", "a", "an", "else", "also"]);
// A request made only of these, and a name, asks about it in general.
const GENERAL = new Set(
  ("@ about and any anything background bio biography brief can could d describe details do everything explain facts find get give have hear hi hello i id info information " +
    "introduce introduction is are was were know learn let like ll ls me more now of ok okay on out overview please pls profile quick s say show so some something story " +
    "summarise summarize summary tell than thanks then there to us want what whats who whos would you your").split(" "),
);
/** Whether words (tokens, with @ for a name) ask for nothing in particular: "tell more about @", "who is @". */
export const asksInGeneral = (asked) => asked.filter((t) => !FILLERS.has(t)).join(" ") === "how about @" || asked.every((t) => FILLERS.has(t) || GENERAL.has(t));

// "funded" also matches "fund", and "created" matches "create" and "make".
const forms = (verb) => {
  const all = verb.endsWith("ed") ? [verb, verb.slice(0, -1), verb.slice(0, -2)] : [verb];
  return `(${[...all, ...(verb === "created" ? ["make", "made"] : [])].join("|")})`;
};
const past = (verb) => (verb === "created" ? "(created|made)" : verb);
const plurals = (noun) => `(${noun}|${noun}s|${noun}es${noun.endsWith("y") ? `|${noun.slice(0, -1)}ies` : ""})`;

// The questions a verb_preposition predicate answers; @ is the known name, at `position` of the fact.
function patterns(predicate, position, role) {
  const [verb, prep, ...rest] = predicate.split("_");
  if (rest.length || !["by", "at", "in", "with", "for"].includes(prep)) return [];
  const f = forms(verb);
  // A role such as WorkOrArtist mixes kinds, so "who" or "which works" would be only partly right.
  const mixed = /[a-z]Or[A-Z]/.test(role ?? "");
  // "Who were Mike Stubbs's collaborators?"
  const owned = role && !mixed ? [`(who|what|which) (is|are|was|were) @ ${plurals(words(role))}`] : [];
  if (position === 0) {
    if (prep === "by") return [...owned, `(who|what) ${past(verb)} @`, `who (is|was|were) @ ${past(verb)} by`];
    if (prep === "at" || prep === "in") return [...owned, `where (is|was|were|did|has|have) @ ${f}( ${prep})?`];
    return [...owned, `who (did|does|has|have) @ ${f} ${prep}`];
  }
  const asked = mixed ? "what" : role ? `(who|what|(which|what) ${plurals(words(role))})` : "(who|what)";
  return [...owned, `${asked} ((is|are|was|were|has been|have been) )?${past(verb)} ${prep} @`, ...(prep === "by" ? [`${asked} (did|has|have) @ ${f}`] : [])];
}

/** { about: true } for "Who is X?", { dsl } for a one-relation lookup, or null to ask the model. */
export async function directLookup(db, question) {
  const found = await findNamed(db, question);
  if (!found.length || found.some((f) => f.start !== found[0].start)) return null;
  const { literal, start, end } = found[0];
  const rest = (s) => tokens(s).filter((t) => !FILLERS.has(t));
  const words = [...rest(question.slice(0, start)), "@", ...rest(question.slice(end))];
  if (asksInGeneral(words)) return { about: true };
  const asked = words.join(" ");
  if (found.length > 1) return null;
  const { status, response } = await db.about(literal, 1);
  if (status !== "ok") return null;
  const pairs = response.predicates.filter((g) => g.facts[0].length === 2);
  const matches = pairs.filter((g) => patterns(g.predicate, g.position, g.roles?.[1 - g.position]).some((p) => new RegExp(`^${p}$`).test(asked)));
  if (matches.length !== 1) return null;
  const [{ predicate, position, roles }] = matches;
  // "Collaborated with" works both ways round, so one direction would be half the answer.
  if (predicate.endsWith("_with") && pairs.some((g) => g.predicate === predicate && g.position !== position)) return null;
  const other = roles?.[1 - position] ?? "Answer";
  return { dsl: `find distinct ${other}\nwhere\n  ${predicate}(${position === 0 ? `${literal}, ${other}` : `${other}, ${literal}`})` };
}
