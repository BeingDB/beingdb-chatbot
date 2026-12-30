# Development

For building a chatbot on your own computer, or changing the chatbot itself. To make
a chatbot from your facts you need none of this: see the
[README](../README.md#make-your-own-chatbot).

## Run it

You need Node 22.7 or later. To run the REWIND chatbot from a checkout:

```sh
git clone https://github.com/beingdb/beingdb-chatbot.git
cd beingdb-chatbot
npm install
npm run serve                     # http://localhost:8010/
```

This uses the benchmark's copy of REWIND in [eval/datasets/](../eval/datasets/).

## Build your own facts

You also need the
[BeingDB](https://github.com/beingdb/beingdb/blob/main/docs/installation.md) version
the chatbot uses; the build says which if yours differs.

```sh
npm run build -- ../my-facts      # or: BEINGDB=/path/to/beingdb npm run build -- ../my-facts
npm run serve -- dist/site        # http://localhost:8010/
```

`dist/site/` works on any static web host. Its `data/` folder has the facts as one file
for [BeingDB WASM](https://github.com/beingdb/beingdb-wasm#the-javascript-api), with a
manifest: checksum, version, licence, source commit and BeingDB version. Building the
same commit again gives the same file. `npm run dataset -- build REPOSITORY --out DIR`
builds only that, and `npm run dataset -- check DIR` verifies one.

## Change the chatbot

```
index.html, src/     the chatbot; nothing in it is specific to a dataset
scripts/             build a site or dataset, serve it
eval/                the benchmark; results stay on your machine
test/                tests
```

`npm test` needs no model. The benchmark asks 66 questions about REWIND in a real
browser and compares the answers with reference answers. Run it before and after a
change, on the same machine.

`npm run knowledge` asks 25 questions with the optional AI notes on, and writes a sheet
for a person to mark: see
[reviewing the AI notes](benchmarking.md#reviewing-the-ai-background-notes).

- [benchmarking.md](benchmarking.md): running and comparing benchmarks.
- [internals.md](internals.md): prompt, grammar, repair, evaluation method, and what
  earlier experiments showed.

WebLLM is an ordinary npm dependency: Dependabot opens a pull request for each release,
and the tests check that the chatbot's models still exist in it.

## The projects

| | |
|---|---|
| [beingdb](https://github.com/beingdb/beingdb) | The database: checks and compiles facts, runs and repairs queries. Has a command line for working on facts |
| [beingdb-wasm](https://github.com/beingdb/beingdb-wasm) | The same database for web browsers, ready built, with a JavaScript API and the query explorer |
| **beingdb-chatbot** (this one) | The chatbot, its benchmark, and the workflow that builds and publishes a site |
| A facts repository, such as [beingdb-rewind-interviews](https://github.com/beingdb/beingdb-rewind-interviews) | Facts and settings, no code |
