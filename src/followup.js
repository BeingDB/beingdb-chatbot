// Follow-up questions: after "Who is Mike Stubbs?", "What did he make?" becomes "What did Mike Stubbs make?".
// Done before anything else reads the question, so lookups and prompts work as for a full question.
import { displayValue, tokens } from "./answer.js";
import { findNamed } from "./about.js";
import { asksInGeneral } from "./direct.js";

const PRONOUN = /\b(he|she|him|his|hers?|they|them|theirs?|its?)\b/gi;
const POSSESSIVE = new Set(["his", "hers", "their", "theirs", "its"]);
// "Is it true that..." refers to nothing.
const EMPTY_IT = /^\s+(true|possible|important|common|hard|easy|worth|likely)\b/i;
// "Who funded her?" and "Who worked with her in 1980?", against "her works".
const AFTER_OBJECT = /^\s*([?.!,;]|$|(and|or|in|at|by|with|for|on|to|from|as|before|after|during|when)\b)/i;
const LEAD_IN = /^(?:(?:and|but|so|ok|okay|then),?\s+)+/i;
const MAX_SUBJECTS = 5;
const WHAT_ABOUT = /^(?:and|(?:and\s+)?(?:what|how) about)\s+(?:the\s+)?$/i;

// In "Show works, their creators", "their" means the works: "they" and "it" look back only past words like these,
// a verb ("Who made it?"), or straight after "did", "was"...
const NOTHING_NAMED = /^((and|but|so|then|ok|okay|please|who|what|where|when|which|how|many|much|why|tell|show|give|list|describe|me|us|about|more|all|of|the)\W+)*$/i;
const AFTER_VERB = /^(\W*(and|but|so|then|ok|okay)\W+)*(who|what)\s+(else\s+)?\w+\s+$/i;
const AFTER_AUXILIARY = /\b(did|do|does|is|are|was|were|has|have|had|can|could|would|will)\s+$/i;
const looksBack = (before) => [NOTHING_NAMED, AFTER_VERB, AFTER_AUXILIARY].some((p) => p.test(before));

/** Remembers what a conversation is about: understand() before answering a question, remember() after. */
export function createConversation(db) {
  // Most recent first.
  let subjects = [];
  let previous;

  const isPerson = async ({ literal }) => {
    const { status, response } = await db.about(literal, 1);
    return status === "ok" && response.predicates.some((g) => g.predicate === "person" && g.facts[0].length === 1);
  };

  // Who or what a pronoun means, as far as the facts tell people from things.
  async function referent(pronoun) {
    const people = await Promise.all(subjects.map(isPerson));
    if (/^it/i.test(pronoun)) return subjects.find((_, i) => !people[i]);
    if (/^th/i.test(pronoun)) return subjects[0];
    return subjects.find((_, i) => people[i]) ?? subjects[0];
  }

  return {
    /** The question in full, or unchanged when it stands on its own. */
    async understand(question) {
      const found = await findNamed(db, question);
      const [first] = found;
      if (previous && found.length === 1 && WHAT_ABOUT.test(question.slice(0, first.start)) && /^\W*$/.test(question.slice(first.end)))
        return previous.question.slice(0, previous.start) + first.name + previous.question.slice(previous.end);
      if (!subjects.length) return question;
      // "Tell me more", "what else?", "go on"
      if (!found.length && (/^\W*(go on|continue)\W*$/i.test(question) || (/\b(more|else)\b/i.test(question) && asksInGeneral(tokens(question)))))
        return `Tell me more about ${subjects[0].name}`;
      let text = "";
      let end = 0;
      for (const m of question.matchAll(PRONOUN)) {
        // A name earlier in the same question is what the pronoun means.
        if (found.some((f) => f.start <= m.index)) break;
        const after = question.slice(m.index + m[0].length);
        const word = m[0].toLowerCase();
        if (!end && /^(th|it)/.test(word) && !looksBack(question.slice(0, m.index))) continue;
        const subject = word === "it" && EMPTY_IT.test(after) ? undefined : await referent(word);
        if (!subject) continue;
        const owns = POSSESSIVE.has(word) || (word === "her" && !AFTER_OBJECT.test(after));
        text += question.slice(end, m.index) + subject.name + (owns ? "'s" : "");
        end = m.index + m[0].length;
      }
      return end ? (text + question.slice(end)).replace(LEAD_IN, "") : question;
    },

    /** `response` holds the rows the answer was written from, if any. */
    async remember(question, response) {
      const found = await findNamed(db, question);
      // A one-row answer with one name in it can be meant too: "Who created Tape Tape?", "What else did he make?"
      const row = response?.results.length === 1 ? Object.values(response.results[0]).filter((v) => v?.type === "atom") : [];
      const answered = row.length === 1 ? [{ literal: row[0].value, name: displayValue(row[0]) }] : [];
      // After two names, a pronoun could mean either.
      if (found.length > 1) subjects = [];
      else {
        const recent = [...found, ...answered];
        subjects = [...recent, ...subjects.filter((s) => !recent.some((r) => r.literal === s.literal))].slice(0, MAX_SUBJECTS);
      }
      if (found.length === 1) previous = { question, start: found[0].start, end: found[0].end };
    },
  };
}
