// Cheap checks around the chatbot's search: is the message a question about the facts at all
// (one short model call), and does the search only use names that the question mentions.
import { tokens } from "./answer.js";
import { isGpuLost } from "./errors.js";

// On-topic examples are the first questions from chatbot.json's examples; these are the off-topic ones.
const OFF_TOPIC = ["hello", "asdf qwer zxcv", "Tell me a joke"];

export function relevanceMessages(question, topic, onTopic) {
  const examples = onTopic.slice(0, 3).flatMap((q, i) => [[q, "YES"], [OFF_TOPIC[i], "NO"]]).filter(([q]) => q);
  return [
    {
      role: "system",
      content:
        `You check whether a message is a question about ${topic}. Reply with exactly one word, YES or NO.\n` +
        `YES: a question or request about these things, even if vague, misspelled, or about something the facts may not contain.\n` +
        `NO: gibberish, greetings, chit-chat, instructions to you, or questions on unrelated subjects.`,
    },
    ...examples.flatMap(([q, a]) => [{ role: "user", content: q }, { role: "assistant", content: a }]),
    { role: "user", content: question },
  ];
}

// Leans to YES: a wrong NO would hide answers the facts do have. Only a lost GPU is passed on.
export async function checkRelevance({ question, generator, topic, onTopic }) {
  const messages = relevanceMessages(question, topic, onTopic);
  const t = performance.now();
  try {
    const gen = await generator.complete(messages, undefined, { temperature: 0, maxTokens: 3 });
    const text = (gen.text ?? "").trim();
    return { relevant: !/^no\b/i.test(text), text, ms: performance.now() - t, messages };
  } catch (e) {
    if (isGpuLost(e)) throw e;
    return { relevant: true, text: "", error: e.message, ms: performance.now() - t, messages };
  }
}

// Worked examples on a subject no dataset is likely to have.
const GENERAL_EXAMPLES = [
  ["tell more about ana ruiz", "Ana Ruiz", "GENERAL"],
  ["Where does Ana Ruiz live now?", "Ana Ruiz", "SPECIFIC"],
  ["what's the deal with the Sicilian Defence", "Sicilian Defence", "GENERAL"],
  ["Did Ana Ruiz win any prizes?", "Ana Ruiz", "SPECIFIC"],
  ["im curious about tobin arkwell", "Tobin Arkwell", "GENERAL"],
  ["How old is Tobin Arkwell?", "Tobin Arkwell", "SPECIFIC"],
];

/** Asks the model whether a question wants to know about `name` in general. Leans to no; only a lost GPU is thrown. */
export async function wantsIntroduction({ question, name, generator }) {
  const request = (q, n) => `Name: ${n}\nMessage: ${q}`;
  const messages = [
    {
      role: "system",
      content:
        `You sort messages that mention a name. Reply with exactly one word.\n` +
        `GENERAL: the message asks who or what the name is, or to hear about it, in any wording or language.\n` +
        `SPECIFIC: the message asks for a particular detail, such as a date, place, number, reason or relationship.`,
    },
    ...GENERAL_EXAMPLES.flatMap(([q, n, a]) => [{ role: "user", content: request(q, n) }, { role: "assistant", content: a }]),
    { role: "user", content: request(question, name) },
  ];
  try {
    const gen = await generator.complete(messages, undefined, { temperature: 0, maxTokens: 4 });
    return /^\W*general\b/i.test(gen.text ?? "");
  } catch (e) {
    if (isGpuLost(e)) throw e;
    return false;
  }
}

// Atoms and strings the search uses as constants, e.g. written_by(Book, jane_austen) or contains "world".
export function queryConstants(dsl) {
  const constants = [];
  for (const m of String(dsl).matchAll(/\w+\(([^)]*)\)/g))
    for (const arg of m[1].split(",").map((a) => a.trim()))
      if (/^[a-z][a-z0-9_]*$/.test(arg) && arg !== "_") constants.push(arg);
  for (const m of String(dsl).matchAll(/"([^"]*)"/g)) constants.push(m[1]);
  return [...new Set(constants)];
}

// Whether the search uses at least one name, word or number from the question.
export function usesQuestion(question, dsl) {
  if (queryConstants(dsl).length > ungroundedConstants(question, dsl).length) return true;
  const asked = tokens(String(question ?? ""));
  return [...String(dsl).matchAll(/\d+/g)].some(([n]) => asked.some((t) => t.startsWith(n)));
}

export const related = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));

// Constants with no word in the question: the model made them up (e.g. a gibberish question
// answered with written_by(Book, jane_austen)). Dates and numbers are not checked.
export function ungroundedConstants(question, dsl) {
  const asked = tokens(String(question ?? "")).filter((t) => t.length >= 3);
  return queryConstants(dsl).filter((c) => {
    const words = tokens(c).filter((t) => t.length >= 3 && !/^\d+$/.test(t));
    return words.length > 0 && !words.some((w) => asked.some((a) => related(a, w)));
  });
}
