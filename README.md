# BeingDB chatbot

**Make a chatbot that answers questions from your own facts and runs entirely in
the visitor's web browser.** There is no server, AI subscription or API key, and
nothing typed into the chatbot leaves the visitor's computer. Publish it free on
GitHub Pages.

**[Try it: the REWIND interview chatbot](https://beingdb.github.io/beingdb-rewind-interviews/)**,
over facts from [interviews with video artists](https://github.com/beingdb/beingdb-rewind-interviews).

```
question
  -> small language model, in the browser (WebLLM)   writes a database query
  -> BeingDB, in the browser (WebAssembly)           checks it, repairs what it can prove, runs it on your facts
  -> answer                                          comes from the facts, never from the model's memory
```

The model only translates the question, and phrases the rows BeingDB returns. A
sentence that leaves out a name, or adds one that isn't in the facts, is discarded in
favour of a plain list. **Show the facts** under each answer lists the exact facts.

## Make your own chatbot

Everything happens on GitHub, in your web browser. Your repository holds only your
facts and settings:

```
predicates/                      your facts, one file per kind of fact
dataset.json                     the dataset's name, version, licence and credit
chatbot.json                     the chatbot's title, topic, suggestions and examples
.github/workflows/publish.yml    builds and publishes the site
```

[beingdb-rewind-interviews](https://github.com/beingdb/beingdb-rewind-interviews) is
a complete example.

1. Create a new **public** repository (GitHub Pages is free only for public ones).
2. Open **Settings → Pages** and set **Source** to **GitHub Actions**.
3. Add your facts and the two settings files, described below, with **Add file →
   Create new file**.
4. Add `.github/workflows/publish.yml`:

   ```yaml
   name: Publish
   on:
     push:
       branches: [main]
     pull_request:
     workflow_dispatch:
   jobs:
     site:
       uses: beingdb/beingdb-chatbot/.github/workflows/publish.yml@v0.1.0
       permissions:
         contents: read
         pages: write
         id-token: write
   ```

Your chatbot is published at `https://<user>.github.io/<repository>/`, and again after
every change. If a fact or an example is wrong, the run in the **Actions** tab turns
red and says what to fix, and the published chatbot stays as it was. A pull request
builds and checks without publishing.

To move to a newer chatbot, change the version after `@`.

### Write your facts

One file per kind of fact, for example `predicates/created_by.pl`:

```prolog
%! created_by(Work, Artist)
% Relates a work to the artist or artist group who made it.
created_by(absence_of_satan, george_barber).
created_by(tape_tape, kevin_atherton).
```

- **One fact per line**, ending with a full stop. The file is named after the fact
  (`created_by`), and every fact in it has the same number of values.
- **The `%!` line names each value**, and the `%` line below it says what the fact
  means. Add both to every file: the language model reads them.
- **Values:** names are lowercase with underscores (`kevin_atherton`, shown as
  "Kevin Atherton"), text goes in quotes (`"A long title"`), numbers are plain (`42`,
  `7.99`), and dates start with `@` (`@1975`, `@1975-06-21`).
- **Use the same name for the same thing everywhere**, so facts connect.

The full syntax is in BeingDB's
[query language guide](https://github.com/beingdb/beingdb/blob/main/docs/query-language.md).

### `dataset.json`

Every field is required.

| Field | |
|---|---|
| `id` | Lower-case letters, digits and hyphens |
| `version` | Three numbers, such as `1.0.0`. Raise it when the facts change |
| `title` | The dataset's name |
| `license` | The licence of the facts, such as `CC-BY-4.0` |
| `attribution` | Who or what to credit |
| `repository` | The repository's `https://` address |

The chatbot's menu shows the title, version, licence and credit.

### `chatbot.json`

| Field | |
|---|---|
| `title` | The chatbot's name. Its first letter is the logo |
| `tagline` | One line under the title |
| `topic` | What the facts cover, in a phrase. The model uses it to recognise off-topic questions |
| `greeting` | The first message |
| `placeholder` | Grey text in the empty question box |
| `suggestions` | Example questions, shown as buttons, four at a time |
| `examples` | Worked examples for the model |
| `model` | Optional: the default [WebLLM model](https://github.com/mlc-ai/web-llm) |

**The examples teach the model your facts**, and matter most. Each pairs a question
with the query that answers it, or with the reason it can't be answered:

```json
{ "question": "Who created Mandala?", "query": "find Person\nwhere\n  created_by(mandala, Person)" },
{ "question": "What price did Tape Tape sell for?", "unsupported": "No predicate records prices." }
```

Aim for 10 to 15 that cover what people will ask: lookups, joins across two kinds of
fact, dates, counting, ordering, and two or three questions your facts can't answer.
Every build runs each query, and fails if one is wrong or finds nothing.

**The terms fit the model's rules to your facts.** Optional: they replace the general
names in the rules the model is given with names from your facts.

| `terms` field | Used to explain | REWIND's |
|---|---|---|
| `kinds` | what has a name | `people, works, places and organisations` |
| `names` | how names are written | `Peter Donebauer -> peter_donebauer, the Tate -> tate` |
| `pattern` | the order of values in a fact | `created_by(Work, Person)` |
| `item`, `group` | counting, and counting per group | `Work`, `Artist` |
| `amount` | totals and averages, with the number second | `duration_minutes(Work, Minutes)` |
| `limit` | what a query can't ask | `artists with more than five works` |

### Optional: the explorer

If the repository has an `explorer.json`, BeingDB's
[query explorer](https://github.com/beingdb/beingdb-wasm#configure-the-page-beingdbjson)
is published too, at `explorer/`, for people who want to write queries themselves.

## What visitors need

The model runs on the visitor's graphics processor (WebGPU), so the chatbot needs a
recent **Chrome or Edge on a laptop or desktop**. The first visit downloads the model
(about 2 GB), and the browser keeps it. Where it can't run, the page says so.

The ☰ menu has other models, and **Show technical details on answers**, which shows
the query, BeingDB's verdict, repairs and timings. `?model=<WebLLM id>` in the address
chooses any other WebLLM model.

## Build on your own computer

You need Node 22.7 or later, and the
[BeingDB](https://github.com/beingdb/beingdb/blob/main/docs/installation.md) version
the chatbot uses; the build says which if yours differs.

```sh
git clone https://github.com/beingdb/beingdb-chatbot.git
cd beingdb-chatbot
npm install
npm run build -- ../my-facts      # or: BEINGDB=/path/to/beingdb npm run build -- ../my-facts
npm run serve -- dist/site        # http://localhost:8010/
```

`dist/site/` works on any static web host. Its `data/` folder has the facts as one file
for [BeingDB WASM](https://github.com/beingdb/beingdb-wasm#the-javascript-api), with a
manifest: checksum, version, licence, source commit and BeingDB version. Building the
same commit again gives the same file. `npm run dataset -- build REPOSITORY --out DIR`
builds only that, and `npm run dataset -- check DIR` verifies one.

## Improve the chatbot

The benchmark in [eval/](eval/) asks 66 questions about REWIND in a real browser and
compares BeingDB's answers with reference answers. Run it before and after a change, on
the same machine:

```sh
npm test                                                      # no model needed
npm run benchmark -- --model Llama-3.2-3B-Instruct-q4f16_1-MLC \
  --machine "<your machine>" --questions eval/questions-v4.json
npm run compare -- <run> <run>
```

`npm run serve` without a folder serves the chatbot from this checkout, over the
benchmark's copy of REWIND in [eval/datasets/](eval/datasets/).

- [docs/benchmarking.md](docs/benchmarking.md): running and comparing benchmarks.
- [docs/internals.md](docs/internals.md): prompt, grammar, repair, evaluation method
  and the experiment log.

```
index.html, src/     the chatbot; nothing in it is specific to a dataset
scripts/             build a site or dataset, serve it
eval/                the benchmark; results stay on your machine
test/                tests
```

WebLLM is an ordinary npm dependency: Dependabot opens a pull request for each release,
and the tests check that the chatbot's models still exist in it.

## License

[MIT](LICENSE)
