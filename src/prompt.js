// Model instructions: DSL rules + live schema + the examples in chatbot.json,
// and the decoding grammars. Model-agnostic: any WebLLM chat model can use it.
import { buildGrammar } from "./grammar.js";

const UNSUPPORTED = "UNSUPPORTED: ";

// Bump when the rules, the schema text, the grammar or the repair message change (benchmarks also record hashes).
// run9: declared argument roles and descriptions from the pack (BeingDB annotations).
// run12: count(Var) (BeingDB 0.3.0) and contains (0.4.0) in the rules, grammar and examples.
// run13: sum/avg/min/max (BeingDB 0.5.0) in the rules, grammar and examples.
// run14: counting is always allowed; check the predicates before refusing; a people-count example;
// the "studied at a college" example uses educated_at (pack v4 merged studied_at into it).
// run15: no example facts for predicates that have a description.
export const PROMPT_VERSION = "nl2dsl-prompt/run15";

// What the rules use as illustrations; chatbot.json's "terms" replaces them with the dataset's own.
export const DEFAULT_TERMS = {
  kinds: "people, things, places and organisations",
  names: "New York -> new_york",
  pattern: "located_in(Thing, Place)",
  item: "Item",
  group: "Group",
  amount: "amount(Item, Amount)",
  limit: "people with more than five friends",
};

export function buildRules(terms = {}) {
  const t = { ...DEFAULT_TERMS, ...terms };
  return `You translate questions about a BeingDB database into BeingDB queries.
BeingDB runs your query and returns the answer, so never answer from your own knowledge.
Reply with only the query. If no predicate below records what the question asks about, reply ${UNSUPPORTED}<reason>. Check the predicate names and descriptions before you do.

Query format:
find Var1, Var2
where
  predicate(Var1, Var2)
  Var2 > @1980

- One clause per line: a predicate from the list, or a comparison of a variable.
- Capitalised words are variables. Names of ${t.kinds} are lowercase atoms: ${t.names}.
- Keep each predicate's argument order: the roles show what goes where, e.g. ${t.pattern}.
- Use the same variable in two clauses to join them. Every find variable must be used in a clause.
- Years are written @1979. Comparisons: =, !=, <, <=, >, >=, Y between @1975 and @1980.
- "not" on its own line, followed by indented clauses, excludes matches. "optional" keeps rows with no match.
- "order by Var ascending" only when the question asks for an order.
- For "how many", count in the query: "find count(${t.item})" gives one number, "find ${t.group}, count(${t.item})" one per ${t.group.toLowerCase()}, and "order by count(${t.item}) descending" ranks them. count counts distinct values.
- For totals, averages, earliest and latest, use sum(Var), avg(Var), min(Var), max(Var) the same way. Keep the thing being added up as a variable: ${t.amount}, not ${t.amount.replace(/\([^,]*/, "(_")}.
- When the question gives only a word or part of a name, do not guess an atom or put the word in a clause: use a variable and add Var contains "word" (ignores case).
- Counting is always allowed. Only questions that need arithmetic (subtract, divide, percentages) or a condition on a count or total ("${t.limit}") are unsupported.`;
}

// A worked example's reply: { question, query } or { question, unsupported: reason }.
export const exampleReply = (e) => e.query ?? `${UNSUPPORTED}${e.unsupported}`;

/** config: chatbot.json's { examples, terms }. */
export function buildPrompt(schema, { examples, terms }) {
  const rules = buildRules(terms);
  const system = `${rules}\n\n${schema.text}`;
  const shots = examples.flatMap((e) => [
    { role: "user", content: e.question },
    { role: "assistant", content: exampleReply(e) },
  ]);
  return {
    rules,
    system,
    messages: (question) => [{ role: "system", content: system }, ...shots, { role: "user", content: question }],
    format: { type: "grammar", grammar: buildGrammar(schema.meta) },
    // For repairs where BeingDB found every predicate: the question is
    // expressible, so the model must fix the query rather than give up.
    fixFormat: { type: "grammar", grammar: buildGrammar(schema.meta, { allowUnsupported: false }) },
    chars: system.length + shots.reduce((n, m) => n + m.content.length, 0),
  };
}

export function parseReply(text) {
  const t = text.trim();
  if (t.startsWith(UNSUPPORTED.trim())) return { status: "unsupported", reason: t.slice(UNSUPPORTED.trim().length).trim() };
  if (t.startsWith("find")) return { status: "ok", dsl: t };
  return { status: "model_error", error: "reply is neither a query nor UNSUPPORTED" };
}

const PREDICATE_RE = /\b([a-z][a-z0-9_]*)\s*\(/g;

// Only clause lines name predicates: count(...) in find/order by is not one.
export function predicatesIn(dsl) {
  const clauses = dsl
    .split("\n")
    .filter((l) => !/^\s*(find|order by)\b/.test(l))
    .join("\n");
  return [...new Set([...clauses.matchAll(PREDICATE_RE)].map((m) => m[1]))];
}

// One-line reminders of the DSL rule behind each BeingDB error code.
const HINTS = {
  syntax_error: "Use: find line, where line, then one clause per line.",
  unknown_predicate: "Use only predicates from the list.",
  arity_mismatch: "Give the predicate exactly the listed number of arguments.",
  unbound_projection: "Every find variable must appear in a clause; remove it or add the clause that binds it.",
  unbound_order_variable: "An order by variable must appear in a clause; remove the order by or bind it.",
  unsafe_negation: "Variables inside not must also appear in a clause outside it; otherwise use _.",
  disconnected_query: "All clauses must be joined through shared variables or constants.",
  literal_type_mismatch: "Check the literal type: years need @ (@1979), strings need quotes, names are lowercase_atoms.",
  comparison_type_mismatch: "Compare years with years (@1979) and numbers with numbers.",
};

// Feed BeingDB's own validation errors back, plus the signatures of the
// predicates they mention (or suggest), so the repair is grounded in the schema.
// Returns the message and whether "unsupported" stays an allowed reply.
// Run 10 (db-guided) also passes BeingDB diagnostics; without them the text is
// exactly run 9's.
export function repairMessage(response, schema, { diagnostics = [], allowUnsupported = false } = {}) {
  const errors = response.errors || (response.error ? [response.error] : []);
  const lines = errors.map((e) => `- ${e.message}${e.line ? ` (line ${e.line})` : ""}`);
  const hints = [...new Set(errors.map((e) => HINTS[e.code]).filter(Boolean))];
  const mentioned = new Set();
  for (const e of errors) {
    for (const s of e.suggestions || []) mentioned.add(s);
    if (e.predicate && schema.names.has(e.predicate)) mentioned.add(e.predicate);
  }
  for (const p of diagnosticPredicates(diagnostics)) if (schema.names.has(p)) mentioned.add(p);
  const found = diagnosticLines(diagnostics);
  const sigs = [...mentioned].filter((n) => schema.signatures.has(n)).map((n) => `  ${schema.signatures.get(n)}`);
  const unknown = errors.some((e) => e.code === "unknown_predicate") || allowUnsupported;
  const text =
    `BeingDB rejected that query:\n${lines.join("\n")}\n` +
    (found.length ? `BeingDB also found:\n${found.join("\n")}\n` : "") +
    (hints.length ? `${hints.join("\n")}\n` : "") +
    (sigs.length ? `Relevant predicates:\n${sigs.join("\n")}\n` : "") +
    (unknown
      ? `Reply with the corrected query, or ${UNSUPPORTED}<reason> if no listed predicate records the needed information.`
      : `The predicates exist, so reply with the corrected query.`);
  return { text, allowUnsupported: unknown };
}

// ---- Run 10: BeingDB diagnostics (BeingDB.diagnose) in repair messages ----

const MAX_DIAGNOSTIC_LINES = 5;

function diagnosticLines(diagnostics) {
  return [...new Set(diagnostics.map((d) => `- ${d.message}${d.line ? ` (line ${d.line})` : ""}`))].slice(0, MAX_DIAGNOSTIC_LINES);
}

function diagnosticPredicates(diagnostics) {
  return diagnostics.flatMap((d) => [d.predicate, ...(d.evidence?.sites || []).map((s) => s.predicate)]).filter(Boolean);
}

// BeingDB can show the data cannot answer the query as asked: a constant that
// is nowhere (or nowhere at that position), or a comparison no stored value can
// satisfy. The model may then say UNSUPPORTED.
const DATA_ABSENT = new Set(["unknown_constant", "constant_not_at_position"]);
const dataAbsent = (response) =>
  (response.diagnostics || []).some((d) => d.severity === "error" && DATA_ABSENT.has(d.code)) ||
  (response.errors || []).some((e) => e.code === "comparison_type_mismatch");

// An invalid query, with BeingDB's diagnostics (response from BeingDB.diagnose).
export function diagnosticRepairMessage(response, schema) {
  return repairMessage(response, schema, { diagnostics: response.diagnostics || [], allowUnsupported: dataAbsent(response) });
}

// A valid query that returned no rows, where BeingDB proves why (proofs:
// error-severity diagnostics). The model may correct it or say UNSUPPORTED.
export function emptyResultMessage(proofs, schema) {
  const sigs = [...new Set(diagnosticPredicates(proofs))].filter((n) => schema.signatures.has(n)).map((n) => `  ${schema.signatures.get(n)}`);
  return (
    `BeingDB ran that query and it returned no rows, because:\n${diagnosticLines(proofs).join("\n")}\n` +
    (sigs.length ? `Relevant predicates:\n${sigs.join("\n")}\n` : "") +
    `Reply with the corrected query, or ${UNSUPPORTED}<reason> if no listed predicate records the needed information.`
  );
}
