# Settings

Every field in the two settings files. To make a chatbot, start with the
[README](../README.md#make-your-own-chatbot).

## `dataset.json`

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

## `chatbot.json`

| Field | |
|---|---|
| `title` | The chatbot's name. Its first letter is the logo |
| `tagline` | One line under the title |
| `topic` | What the facts cover, in a phrase. The model uses it to recognise off-topic questions |
| `greeting` | The first message |
| `placeholder` | Grey text in the empty question box |
| `suggestions` | Example questions, shown as buttons, four at a time |
| `examples` | [Worked examples](../README.md#write-your-examples) for the model |
| `model` | Optional: the default [WebLLM model](https://github.com/mlc-ai/web-llm) |
| `terms` | Optional: see below |

### `terms`

The model is given general rules for writing queries. `terms` replaces the general
names in those rules with names from your facts.

| Field | Used to explain | REWIND's |
|---|---|---|
| `kinds` | what has a name | `people, works, places and organisations` |
| `names` | how names are written | `Peter Donebauer -> peter_donebauer, the Tate -> tate` |
| `pattern` | the order of values in a fact | `created_by(Work, Person)` |
| `item`, `group` | counting, and counting per group | `Work`, `Artist` |
| `amount` | totals and averages, with the number second | `duration_minutes(Work, Minutes)` |
| `limit` | what a query can't ask | `artists with more than five works` |

## `explorer.json`

If the repository has this file, BeingDB's
[query explorer](https://github.com/beingdb/beingdb-wasm#configure-the-page-beingdbjson)
is published too, at `explorer/`, for people who want to write queries themselves.

## In the page's address

`?model=<WebLLM id>` chooses any WebLLM model, including ones not in the menu.
