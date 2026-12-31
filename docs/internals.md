# beingdb-chatbot internals

Technical notes. See the [README](../README.md) for usage, and
[development.md](development.md) for building and testing.
The repository was called `beingdb-webllm` until December 2026. "Run 9" and similar
names refer to [earlier experiments](#what-earlier-experiments-showed).

## Execution path

```
index.html / eval/eval.html
  src/beingdb.js    beingdb-wasm's createBeingDB(), chatbot.json, and the dataset its manifest names
  src/schema.js     predicates() + BeingDB queries -> schema text, signatures
  src/grammar.js    predicates() -> xgrammar EBNF for the reply
  src/prompt.js     rules + schema + chatbot.json's examples; parse reply; repair message
  src/generator.js  WebLLM engine (the only model-specific module)
  src/pipeline.js   ask(): generate -> BeingDB diagnose/query -> bounded repair
  src/guard.js      chatbot only: is the question on topic, and does the query name only what it asks
  src/answer.js     chatbot only: facts -> model-written text -> check (not used by the benchmark)
  src/about.js      chatbot only: a known name -> what the facts record about it
  src/followup.js   chatbot only: "What did he make?" -> the full question
  src/direct.js     chatbot only: a simple question about one known name -> a query, without the model
  src/supplement.js chatbot only, optional: a separate note from the model's own knowledge
  eval/src/score.js compare BeingDB results of generated vs reference queries (evaluation only)
```

`pipeline.ask()` only needs `generator.complete(messages, format, {temperature})`,
so another WebLLM model is a URL parameter (`?model=`), and another runtime would
be a new `generator.js`. BeingDB integration does not depend on the model.

`eval/benchmark.html` (driven by `npm run benchmark`) uses the same modules plus
`eval/src/analysis.js`; see [benchmarking.md](benchmarking.md).

## Runtime and data

`beingdb-wasm` is an npm dependency on a release archive, so `package-lock.json` pins
its checksum. The pages import it and WebLLM by package name: an import map in each
page points to `runtime/` and `vendor/web-llm/`, and Node resolves the same names in
`node_modules/`. A built site has copies of both; `npm run serve` maps those folders to
`node_modules/` and `data/` to `eval/datasets/rewind-interviews/`.

`scripts/dataset.mjs` compiles a dataset repository into an export and `manifest.json`,
and `scripts/build.mjs` adds the page and checks `chatbot.json` against the facts.
Both need the exact BeingDB version in the installed runtime, because fact IDs, and so
the checksum, can differ between versions.

`eval/datasets/rewind-interviews/` is the pinned dataset for the tests and benchmark,
built from the commit in its `manifest.json`. CI rebuilds it from that commit and
compares. To update it, and then the question set's `environmentFingerprint` if it
changed:

```sh
npm run dataset -- build ../beingdb-rewind-interviews --out eval/datasets/rewind-interviews
```

## Schema context

Built at startup from BeingDB only (about 10-30 ms in the browser):

- **Classes**: unary atom predicates with at least 20 facts (`person`, `work`,
  `venue`, `organisation`, `exhibition`), with their members fetched by query.
- **Main predicates** (at least 5 facts): name, a role name per
  argument, and the declared description. A predicate without a description gets its
  first example fact from `predicates()` instead: for a small model, which fact is
  shown changes answers to unrelated questions
  ([measured](benchmarking.md#example-facts)). A role is the one declared in the pack (`role` in
  `predicates()`); for undeclared arguments it is inferred: the class that at
  least 80% of that position's values belong to (`Work`, `Person`), two classes
  for mixed columns (`WorkOrPerson`), `Thing` otherwise, or the literal type
  (`Year`, `Text`, `Number`). Roles are written as variables so the model can
  copy them: `created_by(Work, Artist): Relates a work to the artist or artist
  group who made it.`
- **Other predicates** (137 with fewer than 5 facts): names grouped by argument
  shape, e.g. `(Thing, Year): began_in, started_by, ...`. Their declared roles
  and descriptions are not listed here (that would add ~9,400 chars); they
  appear in repair messages, whose signatures carry declared roles and
  descriptions for every predicate.

Change the pack and the context, grammar and signatures change with it. The
`environmentFingerprint` is checked against the benchmark's question file.

Print the exact prompt with `node eval/show-prompt.mjs [--grammar]`.

## Prompt

System message: short rules (below) followed by the schema, then the worked examples
from the dataset's `chatbot.json` as chat turns. REWIND has 15 (twelve queries, three
`UNSUPPORTED`), checked by `npm run check-eval`; none is an
evaluation question. The prompt is 2,389 tokens in total (Llama 3.2 3B tokenizer).

```
You translate questions about a BeingDB database into BeingDB queries.
BeingDB runs your query and returns the answer, so never answer from your own knowledge.
Reply with only the query. If no predicate below records what the question asks about, reply UNSUPPORTED: <reason>. Check the predicate names and descriptions before you do.

Query format:
find Var1, Var2
where
  predicate(Var1, Var2)
  Var2 > @1980

- One clause per line: a predicate from the list, or a comparison of a variable.
- Capitalised words are variables. Names of people, works, places and organisations are lowercase atoms: Peter Donebauer -> peter_donebauer, the Tate -> tate.
- Keep each predicate's argument order: the roles show what goes where, e.g. created_by(Work, Person).
- Use the same variable in two clauses to join them. Every find variable must be used in a clause.
- Years are written @1979. Comparisons: =, !=, <, <=, >, >=, Y between @1975 and @1980.
- "not" on its own line, followed by indented clauses, excludes matches. "optional" keeps rows with no match.
- "order by Var ascending" only when the question asks for an order.
- For "how many", count in the query: "find count(Work)" gives one number, "find Artist, count(Work)" one per artist, and "order by count(Work) descending" ranks them. count counts distinct values.
- For totals, averages, earliest and latest, use sum(Var), avg(Var), min(Var), max(Var) the same way. Keep the thing being added up as a variable: duration_minutes(Work, Minutes), not duration_minutes(_, Minutes).
- When the question gives only a word or part of a name, do not guess an atom or put the word in a clause: use a variable and add Var contains "word" (ignores case).
- Counting is always allowed. Only questions that need arithmetic (subtract, divide, percentages) or a condition on a count or total ("artists with more than five works") are unsupported.
```

These are the rules for REWIND. The names in them come from `terms` in REWIND's
`chatbot.json`; without `terms`, `buildRules()` uses general ones.

Generation: temperature 0 for the first attempt, `repetition_penalty` 1.0 (the
model default of 1.1 penalises repeating variable names, which every join needs).

## Structured output: a grammar from the predicate list

The reply is constrained with WebLLM's `response_format: {type: "grammar"}`
(xgrammar EBNF) generated from `BeingDB.predicates()`:

```
root ::= query | unsupported
unsupported ::= "UNSUPPORTED: " [^\n]{1,200}
query ::= "find " ("distinct ")? item (", " item){0,5} "\nwhere" line{1,8} block{0,3} tail
item ::= var | count
count ::= "count(" var ")"
line ::= "\n  " clause
clause ::= pattern | var " " op " " value | var " between " value " and " value | var " contains " string
pattern ::= "created_by(" (var | "_" | atom) ", " (var | "_" | atom) ")" | ... (all 168)
```

It guarantees the surface shape: one clause per line, real predicate names,
correct arity, literal syntax per observed argument type (`@1979` where a
column holds years). It checks nothing semantic: binding, joins, connectivity,
types of comparisons, and whether the query answers the question are left to
BeingDB and the evaluation. Lines are newline-separated rather than terminated,
so the model can stop after its last clause (with terminated lines it kept
appending `order by` clauses until the token limit). Clause counts and name
lengths are bounded (longest Rewind atom: 61 characters) because the model
sometimes repeats a clause until `max_tokens`; the bounds cut those cases from
~40 s to ~15-23 s without changing any answer (run 8 vs run 6).

JSON output (`{"status","dsl","reason"}` with a JSON schema) was tried first
(runs 1-2): the DSL inside a JSON string was often malformed (`and` lines,
quoted names, `order by year_created(Work)`), and the model often switched to
`"unsupported"` after an error.

## Validation and repair

```
question -> model -> DSL -> BeingDB.query
                              | ok      -> results (done)
                              | invalid -> BeingDB errors -> model (at most 2 repairs)
```

The repair message contains BeingDB's error messages (with line numbers), a
one-line reminder of the rule behind each error code, and the signatures of
predicates BeingDB mentions or suggests. If none of the errors is
`unknown_predicate`, every predicate used exists, so the repair call uses a
grammar without the `UNSUPPORTED` branch and asks for a fix. Repairs sample at
temperature 0.7 (seed 1, so runs are repeatable): at temperature 0 the model
usually repeated the rejected query verbatim.

Repairs continue the same conversation, so WebLLM reuses the KV cache and
only prefills the ~55 new tokens: a repair costs about 2 s versus 9 s for a new
question.

### BeingDB-guided repair (`--db-guided-repair`, Run 10)

```
model reply -> BeingDB.diagnose
                 | proven repair -> apply, diagnose again (at most 2 passes; no model call)
                 | invalid       -> errors + diagnostics -> model repair
                 | valid         -> BeingDB.query
                                     | rows, or no rows without proof -> done
                                     | no rows + BeingDB proof        -> model repair (UNSUPPORTED allowed)
```

`src/pipeline.js` holds the loop and `src/prompt.js` the two extra message
forms (`diagnosticRepairMessage`, `emptyResultMessage`). All diagnostic logic
is in BeingDB (`Query_diagnostics`, exposed by beingdb-wasm as
`BeingDB.diagnose`); this layer only decides when to call the model.

- When a proven repair is applied, the conversation shows the model the
  query BeingDB judged.
- UNSUPPORTED stays allowed when BeingDB shows the data cannot hold the
  answer: an unknown constant, a constant not at its argument, or a
  comparison no stored value can satisfy.
- With the `model` policy, `repairMessage` produces run 9's text byte for byte.
  `test/replay.test.mjs` replays Run 9's recorded replies to check this.

Each question record gains `efficiency` (calls, BeingDB time, proven repairs,
diagnostic codes and the path taken), and each attempt gains `guided` (every
diagnose result and repair).

### Proven repairs only (`--repair-policy proven-only`, Run 11)

```
model reply -> BeingDB.diagnose
                 | proven repair -> apply, diagnose again (at most 2 passes; no model call)
              -> run 9's path on the resulting query:
                 BeingDB.query | ok (any number of rows) -> done
                               | invalid -> run 9 repair message -> model repair
```

Run 11 isolates the first of Run 10's two mechanisms. BeingDB's diagnostics
are used only to find proven repairs: they are not shown to the model, and an
empty result is accepted like any other. Where BeingDB proves no repair, the
behaviour is exactly run 9's. `test/pipeline.test.mjs` replays Run 9's
recorded replies to check this, and pins Run 10 by replaying its replies.

The three policies are one option, `--repair-policy model|db-guided|proven-only`
(`ask({ repairPolicy })`); `--db-guided-repair` remains an alias of
`db-guided`, and conflicting options are rejected.

## What visitors see

A reply is a short text, whichever way the facts were found. The model always writes it,
in a separate call, and code checks it:

- **From a query's rows** (`phraseAnswer`): with one column, it may not leave out a value
  from a complete result, or add a name or number. With several columns, or when that
  check fails, the model words a sentence around `[LIST]`, without seeing the rows, and
  code puts them in: "These works were made before 1975: Time Check (1971)...". Given the
  rows, Llama 3.2 3B left some out or gave works the wrong year, which the check can't
  always see.
- **From what is recorded about a name** (`phraseRecorded`): each sentence must be
  supported by one fact: its values, its relation, and nearly all its words. Asked for
  flowing prose, Llama 3.2 3B called a work an artist and praised everyone, so the prompt
  asks for one plain sentence for each fact. Unsupported sentences are left out; if too
  few remain, all are replaced.

When the check fails, code builds plain sentences from the facts. When there are no facts,
the reply is the AI note if there is a useful one, and otherwise a fixed sentence. A result
too long to name in full gets a **Show all** link. A useful note also ends an introduction
("What is a Portapak?"). Below other answers it is only a detail, and is not written unless
details are on.

**Show details on answers** (`body.show-tech`) reveals what is always in the page: the
dataset and AI sections, the facts used, the query, the checks and timings.

## Follow-up questions

Every question is answered on its own: the model never sees the conversation, which would
make the prompt longer and the queries worse. Instead `src/followup.js` rewrites a
follow-up in full before anything else reads it:

- **Pronouns** become the last name asked about: "What did he make?" is read as "What did
  Mike Stubbs make?". A one-row answer counts too, so "What else did he make?" works after
  "Who created Tape Tape?". If the facts have a `person(X)` predicate, "he" and "she" look
  for the last person and "it" for the last thing that isn't one.
- **"What about David Hall?"** repeats the last question with the new name.

A pronoun is left alone when a name comes before it in the same question, when the last
question had several names, or when "they" or "it" can mean something else in the
question ("Show works and their creators"). `test/followup.test.mjs` checks that none of
the 66 benchmark questions is changed. The details show the question as it was understood.

## Assisted mode

The **Assisted mode** switch in the ☰ menu is on at every visit. It adds three things:
direct lookups, what the facts record about a name, and, if `chatbot.json` allows them, AI
notes. With it off, visitors see only the results of the model's queries.

### Direct lookups

Small models get even "Who funded Peter Donebauer?" wrong at times. `src/direct.js`
finds the facts for such questions without a query from the model:

1. The question must name exactly one known thing.
2. The rest must match, word for word, a question pattern for a two-value predicate named
   as a verb and a preposition (`funded_by`, `educated_at`). The pattern also settles the
   direction: "Who funded X?" and "Who did X fund?" are different queries.
3. Exactly one predicate must match. It becomes an ordinary query, which BeingDB runs.

Anything else, even one extra word, goes to the model. "Who is X?" and "Tell me about X"
need no query either, and use what is recorded, as below. `test/direct.test.mjs` runs all
66 benchmark questions through this: 10 are answered, each with the reference answer.

### What the facts record about a name

"Who is Kevin Atherton?" can't be written as one query. For questions like it, and when a
question gets no answer (no query, no rows, a failed query, or a search that ignores the
name in the question or is not about it),
`src/about.js` looks for a name in it:

1. BeingDB's `resolve()` finds the names the question mentions, allowing for small
   misspellings. A single word counts only if it has a capital or is the whole question,
   because words like "video" are values too.
2. One match: `about()` lists its facts. Several: the visitor chooses.
3. "Who is X?" uses the largest groups of facts. Any other question uses only the facts
   that share a word with it. If there are none, the chatbot looks at the things X made
   (`created_by`, `founded_by`): "What media did Mike Stubbs use?" finds the medium of one
   of his works, and the reply must name the work. If that fails too, the reply is one
   line. The full list is in the details.
4. Headings in that list read as part of a sentence: `funded_by(Recipient, Funder)` gives
   "Funded by" for the recipient, and `created_by(Work, Artist)` gives "Work created by
   Kevin Atherton" for the artist. Without declared roles, whole facts are shown.

Finding the facts takes a few milliseconds and involves no language model. The benchmark
uses neither this nor direct lookups: it measures the model's queries.

## Optional AI background notes

`src/supplement.js`, used only when `chatbot.json` allows it and assisted mode is on.
With it off, the chatbot makes the same model calls with the same prompts as a chatbot
without the setting, which `test/page.test.mjs` checks.

```
question -> relevance check -> query -> answer, shown
                                          |
     one more model call -> check -> note, shown below
```

- **A separate call, not part of writing the answer.** The written answer is accepted only
  if it adds no name or number to BeingDB's rows, and a reply mixing in general knowledge
  could not pass that check. It would also delay the answer.
- **The next question does not wait for the note to finish.** Asking one, or **Stop**,
  interrupts it (WebLLM's `interruptGenerate`). WebLLM can't stop while it is still
  reading the prompt, so this can take about a second.
- **The prompt** has the topic, the publisher's guidance, the rules, six worked examples
  about chess, the question and the dataset's answer. The query prompt is not included.
  Each piece of outside text is limited in length and put in tags it cannot close.
- **The check** removes sentences that quote a title, or that mention names or figures in
  the dataset's answer that the
  question didn't mention, and withholds a note that gives a link, citation, folio or page
  number, or speaks for the dataset. It cannot tell whether a note is true.
- **The relevance check no longer refuses.** With the option on, "What is video art?" is a
  fair question, and the check also sometimes rejects questions the facts do answer. So
  every question goes to the dataset, and if no answer is found, the reply says only
  that. If the check doubted the question, results are shown only when the search uses a
  name, word or number from it: otherwise "hello" can become a search for old works.
- **Every outcome is named**: no matching facts, a question the facts can't answer, and a
  query that failed each have their own wording above the note.

## Evaluation method

The question set, `eval/datasets/rewind-interviews/questions.json`, has 66 questions
(55 supported, 11 unsupported; see
[the question set](benchmarking.md#the-question-set-and-its-data)). Each supported item has a reference query
(checked by `npm run check-eval` to be valid, non-empty, and to return the
recorded number of rows), the predicates it needs, tags, and optionally `key`
(the reference variables that form the answer; others may be omitted) and
`orderBy`.

A generated query is **correct** if BeingDB's distinct result rows, projected
onto some choice of its columns, equal the reference's distinct rows on the
key columns (or of any `alternatives` reference). Variable names, column
order, extra columns and `distinct` do not
matter; values and types do. With `orderBy`, the generated rows must also be in
the reference order on that column. Syntactically valid but wrong queries fail.

These scores measure **query generation** within a bounded repair loop. Two
related things are not measured. **Grounding**: an accepted query returns only
facts in the store, whatever the model intended. **End-to-end RAG behaviour**:
a wider workflow may inspect results, use diagnostics, reformulate, retrieve
again and synthesise an answer.

Failures are classified automatically: refused, invalid (BeingDB error codes),
wrong predicate (a required predicate missing), argument order (swapping the
arguments of one pattern makes it correct, checked by re-running it through
BeingDB), constant/bound (a reference constant or number missing, e.g.
`Elsa_Stansfield` written as a variable), missing output variable, ordering,
or other.

For unsupported items, correct means the final reply is `UNSUPPORTED`. A valid
query for an unsupported question is counted as "fabricated" (BeingDB shows
real rows, but for a question that was not asked).

Scoring runs in the browser and, from a saved report, in Node against the same
WASM build (`node eval/check-references.mjs report.json`); both agree.
`node eval/show-run.mjs report.json` prints every question, attempt and
BeingDB error of an `eval/eval.html` report.

## What earlier experiments showed

The full log is in the Git history, at
[v0.3.0](https://github.com/beingdb/beingdb-chatbot/blob/v0.3.0/docs/internals.md#experiment-log).
Most comparisons are one run each, on 50 to 66 questions, so differences of a few
points are not conclusive. For the current score, see
[the baseline](benchmarking.md#baseline).

- **Roles and descriptions help.** Showing the model each predicate's declared argument
  roles and description took Llama 3.2 3B from 20/50 to 23/50.
- **BeingDB's proven repairs help most, and cost no model calls**: 23/50 to 28/50. Asking
  the model again whenever BeingDB proved a result empty took 18 more model calls for
  the same score, so `proven-only` is the default.
- **The model's own repairs rarely help.** They make rejected queries valid, but seldom
  correct.
- **The repetition penalty must be off.** The usual 1.1 penalises repeating variable
  names, which every join needs.
- **The model copies the reasons in unsupported examples.** A reason such as "Queries
  cannot filter on a count" was then given for unrelated questions, and plain counts
  were refused.
- **Guessed names were the main failure** once the data was cleaned. BeingDB's
  `replace_constant` repair (`arts_council` to `arts_council_of_great_britain`) then
  took the score from 41/66 to 43/66.
- **Other models:** with an early prompt, Qwen2.5 1.5B scored 14/50 and Llama 3.2 3B
  20/50; Qwen2.5 3B scored 10/50 on a slightly earlier version. Hermes 3 (3B) later
  scored 27/50 against Llama's 28/50. Qwen3.5 2B wrote no valid query, as it began
  every reply with a thinking block.

## Performance (8 GB M1 MacBook Air)

| | Qwen2.5-1.5B | Qwen2.5-3B |
|---|---|---|
| Download | 869 MB (30 shards) | 1,736 MB (62 shards) |
| WebLLM VRAM estimate | 1,630 MB | 2,505 MB |
| First load (download + compile) | 29.5 s | 74 s |
| Load from browser cache | 2.5-6 s | 14-17 s |
| Prompt | ~1,970 tokens | same |
| Prefill | ~240-280 tokens/s | ~135 tokens/s |
| Time to first token | ~7.5-8.3 s | ~14.5 s |
| Decode (grammar-constrained) | ~11 tokens/s | ~8 tokens/s |
| First attempt, median | 10.4 s | 18-19.5 s |
| Repair attempt, median (KV reused, ~55 new tokens) | 2.2 s | 4.1 s |
| Any model call: median / p90 | 9.0 s / 12.2 s | 16.2 s / 20.4 s |
| Question to result, median | 11.0 s | 20.5 s |
| One-off grammar compile (first question per page) | ~10 s | ~10 s |

BeingDB, same runs: `load` 15-40 ms, schema context 10-35 ms, generated
queries 0.6 ms median, 4 ms p90, 11 ms max (53 ms for one heavy 3B query).
BeingDB is under 0.01% of question-to-result time.

Memory: with the 1.5B model loaded the page's JS heap stayed at 25-70 MB (the
model lives in GPU memory). System-wide wired memory was about 3.3 GB during
inference, with other applications open and 23% of memory free; there was no
failure or visible slowdown from memory pressure with either model. Unloading
the model (`?unload=1` on the eval page) releases it.

Prefill dominates: WebLLM has no prefix cache across independent requests, so
every new question re-reads the ~2,000-token system prompt and examples.

## Browser support

BeingDB WASM compatibility is unchanged from `beingdb-wasm` (release build, as in its `prebuilt/`):
it loaded and answered in every browser below. The model needs WebGPU.
Results on the 8 GB M1 Air, final code, 10-question smoke test
(saved as `eval/results/smoke-*.json` up to commit 3494218; a compatibility and determinism check, not an
accuracy measure: 8 of the 10 are questions the model gets right):

| Browser | Model runs | Replies | First attempt, median | Prefill / decode | Notes |
|---|---|---|---|---|---|
| VS Code integrated Chromium 150 | yes | reference | 10.4 s | ~240 / 11 tok/s | all full runs |
| Chrome 153 | yes | identical | 9.2 s | ~270 / 11 tok/s | |
| Safari 27 | yes | identical | 22.9 s | ~100 / 8 tok/s | 2.3x slower than Chromium |
| Firefox 156 | **no** | - | - | - | WebLLM: `maxStorageBuffersPerShaderStage` requested 10, limit 9; BeingDB `load` 532 ms |

The page reports WebGPU/model failures and keeps BeingDB usable (the DSL can
still be run by hand in `beingdb-wasm`'s own demo). Chrome and Safari throttle
background windows heavily; keep the evaluation tab visible.

## What could help next

- Larger or different models: see
  [`eval/models/benchmark-models.json`](../eval/models/benchmark-models.json).
- Using BeingDB's `resolve` to find the names in a question before the model writes the
  query.
- Reusing the instructions between questions. WebLLM reads them again for each one,
  which is most of the waiting time.
