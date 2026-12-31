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

The model only translates the question, and puts the facts BeingDB finds into words. A
sentence that names something the facts don't is discarded, in favour of a plainer one
built from the facts. **Show details on answers** in the ☰ menu lists the exact facts.

## Make your own chatbot

Everything happens on GitHub, in your web browser.

1. Create a new **public** repository (GitHub Pages is free only for public ones).
2. Open **Settings → Pages** and set **Source** to **GitHub Actions**.
3. Add the four files below with **Add file → Create new file**, typing the whole name,
   folders included. This is a complete, tiny chatbot: publish it first, then replace
   the facts and settings with your own.

`predicates/created_by.pl`, your facts:

```prolog
%! created_by(Work, Artist)
% Relates a work to the artist or artist group who made it.
created_by(absence_of_satan, george_barber).
created_by(tape_tape, kevin_atherton).
```

`dataset.json`, which describes the facts. Put in your own repository's address:

```json
{
  "id": "my-facts",
  "version": "1.0.0",
  "title": "My facts",
  "license": "CC-BY-4.0",
  "attribution": "Your name",
  "repository": "https://github.com/you/my-facts"
}
```

`chatbot.json`, the chatbot's texts and examples:

```json
{
  "title": "My chatbot",
  "tagline": "Ask about video art",
  "topic": "video artists and their works",
  "greeting": "Hi! Ask me who made what.",
  "placeholder": "Ask a question…",
  "suggestions": ["Who created Tape Tape?", "What did George Barber create?"],
  "examples": [
    { "question": "Who created Absence of Satan?", "query": "find Artist\nwhere\n  created_by(absence_of_satan, Artist)" },
    { "question": "What did Kevin Atherton make?", "query": "find Work\nwhere\n  created_by(Work, kevin_atherton)" },
    { "question": "How many works are there?", "query": "find count(Work)\nwhere\n  created_by(Work, _)" },
    { "question": "What price did Tape Tape sell for?", "unsupported": "No predicate records prices." }
  ]
}
```

`.github/workflows/publish.yml`, which publishes the chatbot:

```yaml
name: Publish
on:
  push:
    branches: [main]
  pull_request:
  workflow_dispatch:
jobs:
  site:
    uses: beingdb/beingdb-chatbot/.github/workflows/publish.yml@v0.8.0
    permissions:
      contents: read
      pages: write
      id-token: write
```

Your chatbot is published at `https://<user>.github.io/<repository>/`, and again after
every change. If a fact or an example is wrong, the run in the **Actions** tab turns
red and says what to fix, and the published chatbot stays as it was.

To move to a newer chatbot, change the version after `@`.

[beingdb-rewind-interviews](https://github.com/beingdb/beingdb-rewind-interviews) is
a larger example.

### Write your facts

- **One fact per line**, ending with a full stop. The file is named after the fact
  (`created_by`), holds only that kind of fact, and every fact in it has the same
  number of values.
- **The `%!` line names each value**, and the `%` line below it says what the fact
  means. Add both to every file: the language model reads them, and visitors see the
  names as headings, so `Artist` is better than `Thing`.
- **Values:** names are lowercase with underscores (`kevin_atherton`, shown as
  "Kevin Atherton"), text goes in quotes (`"A long title"`), numbers are plain (`42`,
  `7.99`), and dates start with `@` (`@1975`, `@1975-06-21`).
- **Use the same name for the same thing everywhere**, so facts connect. A question such
  as "Who is Kevin Atherton?" uses everything recorded under that name.
- **List your people in `person`**, one `person(kevin_atherton).` for each, if you have
  any. Then "What did he make?" after a question about a work means its maker.
- **Name facts as a verb and a preposition where you can**, such as `funded_by` or
  `educated_at`. Then "Who funded Peter Donebauer?" is looked up at once, without the
  language model.

The full syntax is in BeingDB's
[query language guide](https://github.com/beingdb/beingdb/blob/main/docs/query-language.md).

### Write your examples

The `examples` in `chatbot.json` teach the model your facts, and matter most. Each
pairs a question with the query that answers it, or with the reason it can't be
answered.

Aim for 10 to 15 that cover what people will ask: lookups, joins across two kinds of
fact, dates, counting, ordering, and two or three questions your facts can't answer.
Every build runs each query, and fails if one is wrong or finds nothing. The
[interactive tutorial](https://beingdb.github.io/beingdb-wasm/tutorial/) teaches the
query language.

All the settings are listed in [docs/settings.md](docs/settings.md).

### Optional: general AI knowledge

Normally the chatbot answers from your facts and nothing else. You can also let visitors
ask the language model for background, such as what a term means. This needs chatbot
`v0.6.0` or later in `publish.yml`. Add this to `chatbot.json`:

```json
"supplementaryKnowledge": {
  "enabled": true,
  "promptGuidance": "Explain medieval terms and the wider history. Do not name particular landholders."
}
```

A reply can then end with a short note from the model's own memory, after the words "From
general knowledge". Notes that add nothing are left out. When your facts have no answer,
the model's own answer is the whole reply, and only the details say where it came from. In
the ☰ menu, visitors can:

- turn on **Show details on answers**, which separates the **Dataset answer** from
  **Additional AI knowledge**, marked as not independently verified, and lists the facts
- turn off **Assisted mode**, which removes the notes, and also the direct lookups and
  related facts that help when the model's query falls short. It is on at every visit.

Small models get things wrong, and nothing checks whether a note is true. Try questions
about your subject before you publish with this, and see
[the advice on guidance](docs/settings.md#supplementaryknowledge).

## What visitors need

The model runs on the visitor's graphics processor (WebGPU), so the chatbot needs a
recent **Chrome or Edge on a laptop or desktop**. The first visit downloads the model
(about 2 GB), and the browser keeps it. Where it can't run, the page says so.

The ☰ menu has a second model that needs less memory, and shows the versions of the
chatbot, BeingDB and the facts; quote them when reporting a problem.

## What runs where

| | |
|---|---|
| **Your site** (GitHub Pages or any static host) | Only files: the page, BeingDB, WebLLM and your facts. No program runs there |
| **The visitor's computer** | Everything else: the model, the queries and the answers. Questions are never sent anywhere |
| **Other sites** | The first visit downloads the model from Hugging Face, and a small WebGPU program for it from GitHub. They see an ordinary download, not the questions |

**Offline:** once the model is downloaded, answering needs no network, so an open page
keeps working if the connection drops. Opening or reloading the page does need your
site, because the page itself is not stored for offline use. The browser may delete the
model when the disk is nearly full; the next visit then downloads it again.

## More

- [docs/settings.md](docs/settings.md): every setting.
- [docs/development.md](docs/development.md): build on your own computer, or change the
  chatbot itself.
- [docs/benchmarking.md](docs/benchmarking.md): measure how well it answers.

## License

[MIT](LICENSE)
