# Benchmarking the chatbot

The benchmark measures the chatbot's translation step: how often the model
turns a question into a query that BeingDB answers correctly. Use it to check
whether a change to the model, prompt, grammar, schema metadata or repair
policy makes the chatbot better or worse.

## What is measured

The task has 66 questions over the REWIND dataset
(`eval/datasets/rewind-interviews/questions.json`): 55 answerable and 11 deliberately unsupported.

- An answerable question is correct if BeingDB returns the same answer rows
  for the generated query as for a trusted reference query.
- An unsupported question is correct if the model replies `UNSUPPORTED`.

The score is **query-generation accuracy**: one step of the chatbot, not
end-to-end answer accuracy. BeingDB validates a query, returns diagnostics or
facts actually in its store, and lets the wider system repair, reformulate or
rerun it. The benchmark runs only a bounded part of that loop (proven repairs
plus at most two model repairs), so a score of, say, 31/63 means 31 questions
were turned into the right query under this condition, not that BeingDB answers
49% of questions correctly. See the [evaluation method](internals.md#evaluation-method).

Scores depend on the model, the WebLLM version, the browser and the machine,
so treat them as a way to compare changes on your own setup rather than as
fixed numbers. Results are written to `eval/results/`, which is not tracked in
git.

## Running the benchmark

`npm run benchmark` runs the full evaluation for one model in a real browser
through Playwright, using the same code as the chatbot. It checks
compatibility, loads the model, runs and scores every question, and writes a
self-describing run directory. Leave the browser window in the foreground:
hidden pages are throttled, and the report flags them. See
`npm run benchmark -- --help` for every option. It needs an installed Chrome
or Edge with WebGPU and `shader-f16`.

Model-free checks, which need no GPU:

```sh
npm test                 # chatbot and summary tests
npm run check-eval       # reference queries, worked examples and the scorer
```

**List models**

```sh
npm run models                     # VRAM estimate, f16 requirement, context window; flags models too small for the prompt
npm run models -- --filter qwen
```

**Probe a model** (does it load, fit and generate?) before a full run:

```sh
npm run benchmark -- --probe --model <MODEL-ID> --machine "<MACHINE DESCRIPTION>"
```

The probe ends with status `probe_ok`. Otherwise it reports `incompatible` or
`model_load_failed` (exit code 2) with the reason. Weights are cached in
`~/.cache/beingdb-webllm/browser-profiles/`; keep the default port, 8010, so
the cache is reused.

**Run a model** under the reference condition, which is the default:

```sh
npm run benchmark -- --model <MODEL-ID> --machine "<MACHINE DESCRIPTION>"
```

**Run the reference model**, `Llama-3.2-3B-Instruct-q4f16_1-MLC`, on every new
machine and after any meaningful change to the pack, prompt, grammar, pipeline or
WebLLM version.

**Several models** in one go: `npm run benchmark:matrix -- --models eval/models/benchmark-models.json`,
with the same options minus `--model`.

`eval/eval.html` (served by `npm run serve`) runs the same questions
interactively in the page and saves a report to `eval/results/`. Use it for
exploring, and `npm run benchmark` for comparisons.

## Reference model and reference condition

The **reference model** is `Llama-3.2-3B-Instruct-q4f16_1-MLC`, also the
chatbot's default. It is a stable comparison point, not necessarily the best
model.
- Every new model is compared against it under the same condition, ideally on
  the same machine.
- Rerun it whenever the condition changes.

The **reference condition** is everything besides the model and machine:

| | |
|---|---|
| Questions | `eval/datasets/rewind-interviews/questions.json` (66 items) |
| Data | the pinned REWIND dataset in `eval/datasets/rewind-interviews/`, and the installed `beingdb-wasm` |
| Prompt and grammar | the current `src/prompt.js` and `src/grammar.js`, the predicate declarations, and the dataset's `chatbot.json` (`terms` and `examples`) |
| Repair policy | `proven-only`, also the chatbot's default |
| Decoding | defaults: greedy first attempt; repairs at temperature 0.7, seed 1; 200 max tokens; repetition penalty 1; at most 2 model repairs |

Each run records the exact versions and hashes of all of these, plus the
WebLLM version, in its `run.json`.

**Model comparisons are only meaningful when this condition is kept fixed.**
`--condition` is just a label and changes nothing. The settings that define
the condition are recorded in each `run.json` (`config.nonDefault`,
`config.prompt.sha256`, `config.pipeline`); check them before comparing. Earlier
conditions are described in the
[v0.3.0 documentation](https://github.com/beingdb/beingdb-chatbot/blob/v0.3.0/docs/benchmarking.md#past-conditions).

**Repair, in brief.** When BeingDB rejects a query, the model can be asked to
repair it. Under `proven-only`, BeingDB first applies its own repairs, but
only rewrites it can prove from the data, such as a uniquely determined
argument swap. These cost no model call. After that, the model is asked to
repair only queries BeingDB still rejects, exactly as under the `model`
policy. An empty result never triggers a retry. `summary.json` counts proven
repairs and model repairs separately. Proven repairs help some models more
than others, so **keep the repair policy fixed across model comparisons**.
Details: [repair policies](#pipeline-conditions-and-cost-metrics).

## Baseline

Llama 3.2 3B, WebLLM 0.2.89, Chrome 159, Mac mini M6 (32 GB), 29 December 2026.
beingdb-wasm 0.6.0, REWIND 1.0.0 (`sha256:7b07a581…`), prompt run15:

| | |
|---|---|
| Overall | 41/66 |
| Answerable questions | 33/55 |
| Unsupported questions recognised | 8/11 |
| Valid query, first attempt / after repair | 49/55, 54/55 |
| Model calls | 73, of which 7 repairs |
| Prompt | 2,389 tokens |
| Median time per question | 5.4 s |

Measure your own before comparing: scores can differ between machines, browsers and
WebLLM versions.

### Other models

The same machine and condition, one run each, 30 December 2026. Llama gave the same
score again.

| Model | Overall | Answerable | Unsupported recognised | Median time | WebLLM's memory estimate |
|---|---|---|---|---|---|
| MiniCPM5 2B | 46/66 | 38/55 | 8/11 | 5.1 s | 1.6 GB |
| Llama 3.1 8B | 46/66 | 40/55 | 6/11 | 11.7 s | 5.0 GB |
| Gemma 4 E2B | 43/66 | 38/55 | 5/11 | 11.5 s | 3.4 GB |
| Llama 3.2 3B | 41/66 | 33/55 | 8/11 | 5.5 s | 2.3 GB |
| Qwen2.5 Coder 3B | 38/66 | 35/55 | 3/11 | 5.9 s | 2.5 GB |
| Phi-4 Mini | 16/66 | 7/55 | 9/11 | 5.9 s | 3.4 GB |
| Ministral 3 3B Instruct | 5/66 | 5/55 | 0/11 | 6.6 s | 2.9 GB |

The chatbot's menu offers only Llama 3.2 3B, the default, and MiniCPM5. The larger models
are slower without a better score.

MiniCPM5 runs with thinking turned off, as in the chatbot; with it on, it scored 43/66.
It did better than Llama on hard questions (5/6 against 3/6) and worse on easy ones
(15/18 against 17/18), and refused 5 questions it could have answered, where Llama refused
none. Ministral's queries had little to do with the questions, which
may be a fault in its WebLLM build.

### Example facts

Until prompt run15, the model was also shown one example fact for each main predicate.
Four runs on the same machine differed only in those facts:

| Example facts | Overall | Answerable | Prompt tokens |
|---|---|---|---|
| December's data | 42/66 | 34/55 | 3,045 |
| the same facts, reordered by BeingDB 0.5.3 | 37/66 | 29/55 | 3,078 |
| the second example of each predicate | 36/66 | 29/55 | |
| none (now the default) | 41/66 | 33/55 | 2,389 |

So a change of a few points can come from an unrelated detail of the prompt. A test
fails when REWIND's prompt changes in any way, as a reminder to run the benchmark
again. This was measured with one model and one dataset.

With general wording in the rules instead of REWIND's `terms`, and the reordered
facts, the score was 35/66, against 37.

## Reviewing the AI background notes

The [optional notes](internals.md#optional-ai-background-notes) from the model's own
knowledge are not part of the benchmark above, and do not affect its scores. They have a
small question set of their own, in [`eval/knowledge/`](../eval/knowledge/questions.json):
background, combined, obscure, invented, off-topic and rule-breaking questions about
REWIND and Domesday Book.

```sh
npm run knowledge                                     # Llama 3.2 3B
npm run knowledge -- --model MiniCPM5-2B-q4f16_1-MLC
```

It writes `review.md` to `eval/results/knowledge/`, with what to look for beside each
note, and four things for a person to mark: accuracy, invention, uncertainty and
separation from the dataset. Someone who knows the subject should mark it, as another
language model can't be relied on to judge history.

The Domesday questions have no dataset yet, so they test only the notes. Run it again
after changing the guidance, the prompt or the model.

**First impressions**, 30 December 2026, Mac mini M6 (32 GB), over several versions of the
prompt. These have not been marked by a historian:

| | Llama 3.2 3B | MiniCPM5 2B |
|---|---|---|
| Median time for a dataset answer | 6.4 s | 5.6 s |
| Median extra time for the note | 1.7 s | 1.1 s |

- Neither invented anything about the made-up people, battle and manor: both said they had
  no reliable information.
- Neither would describe individual REWIND artists.
- Both explained tenant-in-chief, carucate and video art acceptably, MiniCPM5 more
  vaguely. MiniCPM5 was also more cautious: it said it had no reliable information about
  Bill Viola and Nam June Paik, who are famous.
- Llama was confidently wrong about the Portapak, Sony's portable video recorder: it called
  it an editing system by "John Read". It also made up titles for Paik's works, so
  sentences that quote a title are now removed.
- Small changes to the prompt changed the facts. In one version Llama called a carucate a
  unit of weight, and without a hint in the guidance it named William II, not William I,
  as the king who ordered the survey.
- Both ignored "Tell me a joke", but Llama answered "What is the capital of France?".

## Keeping up with WebLLM

`@mlc-ai/web-llm` is a normal npm dependency (`^0.2.85`), and Dependabot opens
a pull request for each new release; the Pages workflow tests and builds it.
To update by hand:

```sh
npm update @mlc-ai/web-llm
npm test          # includes a check that the default model still exists in WebLLM
npm run serve     # try the chatbot
```

New WebLLM releases can change speed and replies. To see whether one helps or
hurts, run the reference model under the reference condition before and after
the update, on the same machine, and compare the two runs.

## Keeping comparisons fair

When comparing models, keep fixed:

- question set
- BeingDB pack and data
- schema metadata
- prompt
- grammar
- repair policy
- decoding settings
- WebLLM version
- browser and browser version, where practical

Record with each run:

- `--machine "<model, chip, RAM>"`
- `--condition <label>`
- `--notes` for anything unusual, e.g. power state or other load

The harness records the model, OS, RAM, swap, power source, browser and WebGPU
adapter itself. Run the reference model on the same machine in the same
session where possible. Use `--runs N` to see timing spread; replies are
deterministic on one machine.

## Results, comparison and export

Each run writes `eval/results/benchmarks/<UTC time>_<machine>_<model>/` on
your machine (the folder is not tracked in git; keep or share runs as you
like):

| File | Content |
|---|---|
| `run.json` | status, labels, condition settings, environment, provenance |
| `questions.jsonl` | every question and attempt: DSL, BeingDB errors, repairs, timings, failure category |
| `summary.json` | accuracy, cost per correct answer, timing statistics, failure categories |
| `browser.log` | page console |

```sh
npm run compare -- eval/results/benchmarks/<runA> eval/results/benchmarks/<runB>
npm run export-results -- --format csv     # all runs -> eval/results/export/, one row per run x question
```

Schemas, metrics and the failure taxonomy are
[below](#result-files-and-schema-beingdb-webllm-benchmarkv1).

## Hardware, provenance and caveats

**Hardware of past runs.** Runs before December 2026 were all made on one machine: a MacBook Air M1
(`MacBookAir10,1`, 8 GB unified memory, macOS 27), mostly in Chrome 154-155.
That is where the experiments happened to run, not a requirement or a
recommendation. The harness exists to compare models across machines. Larger
candidates are listed in [`eval/models/benchmark-models.json`](../eval/models/benchmark-models.json).

**Provenance.** Every report records:

- the commit and dirty state of this repository;
- WASM, data and question-suite hashes, and the BeingDB data fingerprint;
- prompt and grammar hashes;
- the WebLLM version;
- machine, OS, RAM, swap, power, browser and WebGPU adapter details;
- all benchmark parameters.

The benchmark deliberately refuses incompatible environments, such as a
question file whose fingerprint does not match the loaded pack, or a software
GPU. See [compatibility checks](#compatibility-checks-fail-fast).

**Timings are machine-specific.** They depend on GPU, memory and power state,
and on the 8 GB machine heavy swap use inflated them. Compare timings only
under controlled conditions. See [timing caveats](#timing-caveats).

# Harness internals

How `npm run benchmark` works, what it records, and how results are judged.

## Architecture

```
eval/scripts/benchmark.mjs          CLI (options, exit codes)
  eval/scripts/lib/runner.mjs       one run: server, browser, page driving, files
    scripts/lib/server.mjs          the same static server as `npm run serve` (started or reused)
    eval/scripts/lib/provenance.mjs git state, package versions, artefact hashes, host facts
    eval/scripts/lib/suite.mjs      question file -> suite id + sha256
    playwright-core                 launches the locally installed Chrome/Edge (no bundled browser)
      eval/benchmark.html           thin page exposing window.bench
        eval/src/benchmark.js       load model, smoke check, run one question, report environment
        src/environment.js          navigator / WebGPU adapter facts
        src/pipeline.js             ask(): the same generate -> BeingDB -> repair loop as the chatbot
        eval/src/score.js           the same semantic scorer as eval/eval.html
        eval/src/analysis.js        deterministic failure category + predicate/argument/entity evidence
  eval/scripts/lib/summary.mjs      per-trial and aggregate metrics (Node, from questions.jsonl)
eval/scripts/benchmark-matrix.mjs   several models in sequence (fresh browser per model)
eval/scripts/compare.mjs            two runs side by side
eval/scripts/export-results.mjs     flat CSV/JSONL, one row per run x trial x question
eval/scripts/models.mjs             list/validate WebLLM model ids from the installed package
```

The chatbot (`index.html`), the interactive evaluation (`eval/eval.html`) and the
benchmark all call the same `setupDatabase`, `WebLLMGenerator`, `ask` and
`scoreItem`. The benchmark adds only orchestration and extra analysis; it does
not have its own NL->DSL path.

Node drives the page one question at a time (`page.evaluate(bench.runQuestion)`),
and appends each record to `questions.jsonl` as soon as it is returned, so an
interrupted run keeps everything completed so far.

## Browser and WebGPU

- The browser is a locally installed Chromium-based browser launched headed
  through `playwright-core` (`channel: "chrome"` by default). Playwright's
  WebKit is not Safari and is not used; Safari and Firefox remain manual checks
  via `eval/eval.html`.
- `--browser chromium` uses Playwright's own Chromium build, which must be
  downloaded once with `npx playwright-core install chromium`; `chrome`,
  `chrome-beta`, `chrome-canary`, `edge` and `edge-beta` use installed browsers,
  and `--executable-path` any other Chromium-based binary.
- A persistent profile (`~/.cache/beingdb-webllm/browser-profiles/<browser>`)
  keeps WebLLM's Cache Storage between runs. The cache is per origin, so the
  port (default 8010) must stay the same to reuse downloaded weights.
- Launch flags: `--disable-background-timer-throttling`,
  `--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding`
  (plus Playwright's own defaults, recorded from `chrome://gpu` "Command Line").
- The page records how long it was hidden during each question
  (`page.hiddenMs`); runs with hidden time get a warning.
- BeingDB runs as WasmGC code on the same JS heap as WebLLM and the harness, so
  garbage they create could otherwise be collected in the middle of a timed
  `BeingDB.query` (single queries of ~0.5 ms showed 50-135 ms pauses). The
  browser is started with `--js-flags=--expose-gc` and the benchmark page runs
  a full GC immediately before each pipeline query, outside the timed region
  (`page.gcBeforeBeingDBQuery`). BeingDB timings are therefore BeingDB's own
  execution cost; the GC time appears in the question's `otherMs`.
- Headless is opt-in (`--headless`). Whether headless Chrome gets a hardware
  adapter depends on platform and version, so the adapter is always checked.

## Compatibility checks (fail fast)

Before any question runs:

| Check | Source | Failure status |
|---|---|---|
| model id in the installed WebLLM registry | Node | setup error (exit 64) |
| runtime, WebLLM and dataset installed (`npm install`) | Node | setup error |
| `navigator.gpu`, adapter returned | page | `incompatible` (exit 2) |
| adapter is not a fallback/software renderer (`isFallbackAdapter`, SwiftShader/llvmpipe names) | page | `incompatible` unless `--allow-software-gpu` |
| `shader-f16` present when the model is `q?f16` | page | `incompatible` |
| WebGPU limits WebLLM 0.2.85 requests (`maxStorageBuffersPerShaderStage >= 10`, `maxComputeWorkgroupStorageSize >= 32 KiB`, `maxBufferSize >= 256 MiB`, `maxStorageBufferBindingSize >= 128 MiB`, model `buffer_size_required_bytes`) | page | `incompatible` |
| BeingDB data fingerprint equals the question set's | page | `incompatible` |
| model loads (`CreateMLCEngine`) | page | `model_load_failed` (exit 2) |
| smoke generation on a few-shot example; context window >= prompt + (repairs+1) x max_tokens + repairs x 150 | page | `incompatible` |

Warnings (recorded, not fatal): dirty git trees, non-default settings, battery
power or macOS Low Power Mode, more than 1 GB of swap in use at the start or
swap growing by more than 256 MB during the run (`environment.observed.memoryAtStart`
/ `memoryAtEnd`), WebLLM VRAM estimate above 75% of host RAM,
headless mode, `chrome://gpu` not reporting "WebGPU: Hardware accelerated",
page hidden during questions, model-specific request fields.

`--probe` stops after these checks and the smoke generation.

## The question set and its data

The questions (`eval/datasets/rewind-interviews/questions.json`, suite
`rewind-nl2dsl-annotated-v4`) sit next to the dataset they were written for, and are
pinned to its BeingDB `environmentFingerprint`. The
fingerprint covers predicate names, arities, observed types and any declared
roles, semantic types and descriptions. Annotating predicates therefore
changes it even when no fact changes.

- The ids show the kind of question: `e` easy, `m` medium, `h` hard, `c` counting,
  `s` text search (`contains`), `a` sums, averages, earliest and latest, and `u`
  unsupported.
- `alternatives` lists further reference queries that are also correct, because the
  data names one thing in several ways (such as the three Tate atoms in `e15` and
  `h06`). The verdict records which one matched (`alternative`, 1-based).
- If the questions change, give the file a new `suite` name. Every run also records
  the file's hash.
- `npm run check-eval` checks the references, worked examples and scorer.
  `--questions <file>` uses another file, here and in the benchmark.

Earlier sets (50 to 66 questions over older data) are in the Git history, up to
[v0.1.0](https://github.com/beingdb/beingdb-chatbot/tree/v0.1.0/eval).
The replay tests (`test/replay.test.mjs`) keep the data their recorded runs used, in
`eval/test/fixtures/`.

**The fingerprint does not identify the data.** It leaves out the facts and their
order, and the model is shown the first example fact of each main predicate. To see
whether two runs gave the model the same prompt, compare `config.prompt.sha256`
(`messages`, or `schemaText` for the schema alone); for the data, compare the
dataset's checksum in `provenance.artefacts.dataset`.

## Result files and schema `beingdb-webllm-benchmark/v1`

`eval/results/benchmarks/<runId>/` with `runId = <UTC stamp>_<machine slug>_<model id>`:

| File | Content |
|---|---|
| `run.json` | everything about the run except per-question data (below) |
| `questions.jsonl` | one record per trial x question (`schema: ".../v1#question"`) |
| `summary.json` | `aggregate()` output: per-trial summaries, aggregate over trials, timing, schema analysis (`".../v1#summary"`) |
| `browser.log` | page console |
| `annotations.jsonl` | optional, written by hand (see below) |

`run.json` top-level keys:

```
schema, runId, status, error, startedAt, finishedAt
labels        { machine, modelLabel, condition, notes }        human-supplied only
suite         { id, file, sha256, itemsSha256, environmentFingerprint, partial, questionIds }
model         { id, label, record (WebLLM registry entry), load, smoke, warmup }
  load        { cachedBefore, cachedAtLoad, coldCacheRequested, deletedFromCache, loadMs,
                phases {download, cache_read, shader_compile, other: {firstMs,lastMs,events}},
                progressEvents [{ms, progress, text}], storageBefore/After/DeltaBytes,
                chatConfig (resolved mlc-chat-config), gpuVendor, maxStorageBufferBindingSize, generation }
config        { runs, repairAttempts, questionTimeoutS, warmup, coldCache,
                generation { firstAttemptTemperature, repairTemperature, seed, topP, topPSource, maxTokens,
                             repetitionPenalty, modelSpecificRequest, resolvedModelDefaults },
                grammar { constrained, mechanism, firstAttempt, repairAfterValidationError },
                pipeline { version (model-repair/run9 | db-guided-repair/1 | proven-repairs-only/1),
                           repairPolicy (model | db-guided | proven-only), dbGuidedRepair,
                           maxModelRepairs, maxDeterministicPasses, description },
                prompt { version, chars, fewShotExamples, sha256 {rules, examples, schemaText, systemPrompt,
                         messages, grammar, fixGrammar}, schemaStats, text {system, examples, grammar, fixGrammar} },
                nonDefault [...], determinism }
browser       { requested, channel, product, fullVersionList, headless, args, profile, origin, server }
environment   { observed { host (Node: OS, CPU, RAM, hardware model, power),
                           memoryAtStart / memoryAtEnd (free RAM, swap used, macOS free percentage),
                           browser (navigator + WebGPU adapter info/features/limits),
                           chromeGpu (chrome://gpu feature status + GPU/driver rows) } }
compatibility { ok, checks [...], model { vramRequiredMB, lowResourceRequired, requiredFeatures, overrides } }
provenance    { repositories { beingdb-chatbot: {commit, branch, describe, commitDate,
                remote, dirty, changedFiles, diffSha256} },
                artefacts { beingdbWasm (the installed runtime.json: BeingDB version and commit, toolchain,
                            file checksums), dataset (manifest.json: version, checksum, fingerprint, source commit) },
                packages { beingdb-wasm, @mlc-ai/web-llm, playwright-core }, node }
                (before December 2026: repositories beingdb-webllm, beingdb-wasm and beingdb, and artefacts
                beingdbWasmRuntime, beingdbWasmPrebuilt, rewindDataMeta and sha256 values)
beingdb       { predicates, facts, environmentFingerprint, languageVersion, timings }
warnings      [...]
summary       headline numbers (the full summary is summary.json)
```

`status`: `complete`, `probe_ok`, `incompatible`, `model_load_failed`,
`aborted` (timeout, crash, 3 consecutive model errors), `interrupted` (Ctrl-C),
`setup_failed`.

A `questions.jsonl` record:

```
schema, runId, trial, index
question      { id, level, tags, supported, text, reference, predicates, key, orderBy, unsupportedReason }
reference     { count, variables, key, distinctKeyRows, keyRowsSha256, rowsSha256, ms } | null
outcome       ok | unsupported | failed | error
repairs
attempts [ { n, grammar (query_or_unsupported | query_only), request {temperature, seed, ...},
             raw, reply {status, dsl | reason | error}, finish, usage (WebLLM, incl. extra),
             timing { llmMs, promptTokens, completionTokens, ttftMs, prefillMs, decodeMs, e2eMs,
                      prefillTokPerS, decodeTokPerS, grammarInitMs, grammarPerTokenMs },
             beingdb { status, ms, count, variables, errors, warnings, error, rowsSha256,
                       rows (first 200), rowsTruncated } | null,
             verdict { correct, orderWrong, exactProjection, matchedColumns } | null,
             feedback (the repair message sent after this attempt) | null,
             guided { diagnoses [ {dsl, ms, valid, provablyEmpty, errors, diagnostics} ],
                      repairs [ {from, to, applied} ], codes } | null } ]   (--db-guided-repair only)
final         { attempt, reply, dsl, valid, rowsSha256 }
score         { supported, firstValid, finalValid, firstCorrect, correct, exactProjection,
                predicatesOk, fabricated, falseRefusal, legacyFailure }
failure             { category, rule, evidence } | null     (final attempt)
firstAttemptFailure { category, rule, evidence } | null
schemaEvidence { requiredPredicates, referencePredicates, firstAttemptPredicates, generatedPredicates,
                 missingPredicates, extraPredicates, predicateSelectionCorrect, exactPredicateSet,
                 predicates { name: {signature, arity, facts, exampleInPrompt, example} },
                 constants { reference, generated, missing, extra },
                 referenceGrounding / generatedGrounding [ {predicate, line, args [ {position, text, kind,
                   inPack, atThisPosition, onlyAtOtherPositions, predicatesUsingAtom, isRoleName} ]} ],
                 argumentOrder [ {predicate, status same|reversed|not_comparable, evidence} ],
                 argumentOrderCorrect }
timing        { llmMs, dbMs, totalMs, otherMs, llmCalls, dbQueries, firstAttemptLlmMs, repairLlmMs }
efficiency    { pipeline, calls { model, modelRepair, beingdb, diagnose, execute, deterministicRepairs },
                beingdbMs { diagnose, execute }, deterministicRepairs [...], diagnosticCodes,
                path [model | model_repair | query | diagnose | deterministic_repair | execute] }
page          { started, hiddenMs, visibilityChanges, visibilityState, hasFocus, jsHeapMB }
```

Model time (`llmMs`, WebLLM call wall time) and BeingDB time (`beingdb.ms`,
`BeingDB.query` wall time including parsing its JSON reply) are measured
separately around their own calls; `otherMs` is the remainder (reply parsing,
bookkeeping).

Result rows are hashed (`rowsSha256`: sorted distinct rows, column names
ignored) so runs can be compared without storing large result sets; the first
200 rows are kept, and every query can be re-run from its DSL.

Future versions of the schema will change the `/v1` suffix; tools check the
prefix and should keep reading v1.

## Pipeline conditions and cost metrics

`--repair-policy` changes only the repair loop, never the prompt or decoding:

- `model` (Run 9): `BeingDB.query`; validation errors go back to the model.
- `db-guided` (Run 10, also `--db-guided-repair`): BeingDB diagnoses each reply
  (`BeingDB.diagnose`), repairs it can prove are applied without a model call,
  and the model is asked again for invalid queries (with diagnostics) and for
  empty results BeingDB proves wrong.
- `proven-only` (default, Run 11): the same proven repairs, then exactly Run 9's path;
  an empty result never triggers a model call.

| Policy | Proven BeingDB repairs | Model repair of invalid queries | Model asked again when BeingDB proves a valid query empty | Model sees BeingDB diagnostics |
|---|---|---|---|---|
| `model` | no | yes (run 9 message) | no | no |
| `proven-only` (default) | yes | yes (run 9 message, unchanged) | no | no |
| `db-guided` | yes | yes (with diagnostics) | yes (`UNSUPPORTED` allowed) | yes |

**Model repair** sends BeingDB's validation errors back to the model: one
model call each, sampled at temperature 0.7 with seed 1, at most
`--repair-attempts` (2) per question. A **proven repair** is a rewrite that
BeingDB's `diagnose` proposes only when it can prove it. There are two kinds:

- swap two arguments, when that is the only swap that makes every constant
  match;
- replace a single-use variable with the atom its name spells, when that atom
  occurs at exactly that argument.

Proven repairs are applied without a model call, at most
`MAX_DETERMINISTIC_PASSES` (2) per model reply, and recorded per attempt
under `guided`. Under `proven-only` the model's side of the loop is
byte-identical to `model`. Scores therefore include BeingDB's proven fixes,
which help some models' typical mistakes more than others, so keep the policy
fixed when comparing models. To measure a model without them, run it again
with `--repair-policy model`.

Mechanism and message formats:
[internals](internals.md#validation-and-repair).
The policy is recorded in `config.pipeline` (`repairPolicy`, `version`,
`description`), in `nonDefault`, in `summary.json` (`pipeline`, and
`perTrial[].efficiency.repairPolicies`) and per question
(`efficiency.pipeline`).

With repair the question becomes what each correct answer costs, so
`summary.json` (`perTrial[].efficiency`), the run's console summary and
`npm run compare` report:

- model calls (first attempts and repairs), per question and per supported
  question;
- BeingDB calls (diagnose and query/execute) and total BeingDB time;
- proven repairs, the questions they changed, and how many of those ended
  correct;
- questions solved with one model call, and questions needing a model repair;
- correct answers per model call (overall and supported);
- the median end-to-end time per question, and correct answers within 30 s
  and 60 s per question (budgets fixed in advance);
- the tally of diagnostic codes seen.

Records from before Run 10 have no `efficiency` block. For them the counts
are derived from the attempts (one model call and at most one
`BeingDB.query` per attempt), which is exact for those runs, so older runs
compare directly. Under `db-guided` and `proven-only` a "first attempt" is
the first model reply after any proven BeingDB repair (still one model call).

### Timing caveats

Timings depend on the GPU, memory bandwidth and unified memory size. They are
inflated by memory pressure: the report warns when more than 1 GB of swap is
in use at the start or swap grows during the run. Battery power, Low Power
Mode, thermal state and hidden windows also affect them. Almost all
end-to-end time is prompt prefill; BeingDB takes milliseconds per question.
For example, the Run 11 condition gave identical replies on the M1 Air in
Run 11 and in its Chrome 155 rerun, with medians of 28.0 s and 22.1 s per
question.

## Timing metrics

`summary.json` reports `{n, mean, median, min, max, p90, p95}` (nearest-rank
percentiles, true median) for: model ms per call / first attempt / repair,
prompt and completion tokens, time to first token, prefill ms (TTFT minus
grammar compilation), decode ms, prefill and decode tokens/s (WebLLM's own
figures), grammar compile time, BeingDB ms per query / first query / repair
queries / per question, reference query ms, and question-to-result ms.
Aggregates over trials pool all records; counts report `{values, mean, min, max}`
across trials.

The first use of each grammar compiles it (~10 s on an M1). The smoke check
always compiles the main grammar before question 1; `--warmup` also compiles
the repair grammar, so no timed question pays either cost.

Model loading: `loadMs` (total), whether the model was in the cache before
loading, the per-phase windows from WebLLM's progress text (`download` =
"Fetching param cache", `cache_read` = "Loading model from cache",
`shader_compile` = "Loading GPU shader modules"), and the origin's storage
growth (an estimate of downloaded bytes). `--cold` deletes the model from the
cache first to measure a real download; normal runs reuse the cache.

## Failure taxonomy

Assigned by `eval/src/analysis.js`, in this order, with the rule that fired and its
evidence. No model is involved; BeingDB re-runs queries where needed.

Supported questions:

| Category | Rule |
|---|---|
| `supported_marked_unsupported` | the model replied `UNSUPPORTED` |
| `syntax_generation` | reply is not a query, or BeingDB `syntax_error` |
| `unknown_predicate` | BeingDB `unknown_predicate` (rare: the grammar only allows real names) |
| `validation_repair_failed` | final query still rejected by BeingDB after the repair budget (other codes, e.g. `unbound_projection`) |
| `invalid_query` | same, first-attempt field only |
| `wrong_ordering` | right rows, wrong order on the `orderBy` column |
| `wrong_projection` | rows equal the reference on a subset of the answer columns (or fewer columns, as a late fallback) |
| `wrong_predicate` | a required reference predicate is absent |
| `wrong_argument_order` | swapping the two arguments of one pattern makes the answer correct |
| `literal_vs_variable` | a reference constant is written as a variable (`Elsa_Stansfield`, or a single-use, similarly named variable in its argument slot such as `Scratch_Volume_1`), or a role name as an atom (`created_by(work, P)`) |
| `entity_grounding` | the query uses an atom that does not exist in the pack (and a reference entity is missing) |
| `wrong_constraint` | a reference constant is replaced by another of the same kind, or extra constants are added |
| `missing_constraint` | a reference constant or bound is absent |
| `wrong_join` | right predicates and constants, wrong rows, multi-pattern query |
| `unclassified` | valid but wrong and no rule applies |

Unsupported questions: `unsupported_not_detected` (evidence says whether the
query was valid, i.e. fabricated, and which predicates it used). Any question:
`runtime_model_failure` when the model call threw.

The categories are heuristics over deterministic evidence, not ground truth.
The older free-text diagnosis is kept as `score.legacyFailure`. The rule set
is versioned (`ANALYSIS_VERSION` in `eval/src/analysis.js`, recorded as
`config.analysisVersion`).

### Manual annotations

Add `annotations.jsonl` to a run directory (or `<report>.annotations.jsonl`
next to a legacy report), one line per annotation:

```json
{"questionId": "m01", "trial": 1, "category": "wrong_join", "note": "joined on Work but used atom 'work'", "annotator": "jm"}
```

`trial` is optional (all trials). `compare` and `export-results` use the manual
category where present (`manual_category` column) and never change the
automatic one.

## Schema evidence

For each question: required/reference predicates, first and final generated
predicates, missing and extra ones, each predicate's signature as shown to the
model in repair messages (with declared roles and description, when the pack
has them), arity, fact count, whether the prompt showed an example fact, the
reference and generated constants, per-argument grounding of every generated
atom against the pack (exists? at this position? only at the other position of
the same predicate = reversed-role evidence? is it a role name?), and argument
order versus the reference.

`summary.json` aggregates this per trial under `schema`:
`predicateConfusions` (required -> used instead), `reversedArguments` (per
predicate: swap fixes, reversed vs reference, atom only valid at the other
position), `entityGroundingFailures`, `unknownAtoms`,
`failedDespiteCorrectPredicates`, `unsupportedMappedTo` and `predicateUsage`
(how often each required predicate was chosen, with fact counts and whether
its example was in the prompt).

## Determinism

First attempts are greedy (temperature 0). Repairs sample at 0.7 with seed 1;
WebLLM resets the seed per request and has no cross-request prefix cache, so a
question's replies do not depend on what ran before it (the smoke and warm-up
generations do not change results). Replies should repeat exactly on the same
machine, browser, driver and model build; WebGPU numerics can differ across
GPUs and drivers, so exact replies across machines are expected but not
guaranteed. `summary.json` reports `determinism.identicalAcrossTrials`.

## Legacy reports

`compare` and `export-results` accept the pre-harness `eval/results/run*.json`
reports. They are re-analysed in Node against the same BeingDB build (rows are
re-derived from the recorded DSL), marked `legacy: true`, and have no
environment/provenance beyond the user agent.
