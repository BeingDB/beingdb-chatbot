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
| `supplementaryKnowledge` | Optional: see below |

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

### `supplementaryKnowledge`

Adds notes from the language model's own knowledge below the dataset's
answers. Without it, the chatbot answers only from the facts.

| Field | |
|---|---|
| `enabled` | `true` adds the notes while the visitor's **Assisted mode** switch is on, as it is at every visit. `false` removes the notes, but not the switch, which also controls [lookups without the model](internals.md#assisted-mode) |
| `promptGuidance` | Optional: what to explain and what to avoid, in at most 800 characters |

The guidance is used only for the notes. It never affects how questions become queries,
and it can't change the chatbot's rules: no sources or links, no claims about what the
dataset contains, and nothing about the names and figures in its answer.

**Writing guidance**

- Say which terms and background help your readers.
- Say what the model should leave alone, such as particular people or quantities.
- State the key facts it gets wrong. For example, Llama 3.2 3B credited Domesday Book to
  William II until the guidance named William I.

For a Domesday dataset:

```json
"supplementaryKnowledge": {
  "enabled": true,
  "promptGuidance": "Explain medieval terms, the Norman Conquest, why Domesday Book was made, and how landholding, taxation and society worked. King William I (the Conqueror) ordered the survey at the end of 1085. Do not name particular holdings, landholders, quantities or manuscript references, and say when historians are unsure."
}
```

For REWIND, which also says who was interviewed, and what a Portapak is because Llama got
it wrong:

```json
"supplementaryKnowledge": {
  "enabled": true,
  "promptGuidance": "The dataset comes from the REWIND archive's interviews with ten artists: David Hall, Kevin Atherton, Rose Garrard, Madelon Hooykaas, Peter Donebauer, David Critchley, Judith Goddard, George Barber, Anna Ridley and Mike Stubbs. If asked who one of them is, say only that they are one of the artists interviewed for REWIND. Do not describe the lives, works, exhibitions or words of any artist. Explain video art, experimental media, their terms and techniques, and the artistic, cultural and technological background of the 1970s to 1990s. The Portapak was a portable video recorder that Sony introduced in the late 1960s."
}
```

## `explorer.json`

If the repository has this file, BeingDB's
[query explorer](https://github.com/beingdb/beingdb-wasm#configure-the-page-beingdbjson)
is published too, at `explorer/`, for people who want to write queries themselves.

## In the page's address

`?model=<WebLLM id>` chooses any WebLLM model, including ones not in the menu.
