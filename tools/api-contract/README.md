# Checks for the API contract

`docs/api` is written by hand. This folder checks it and fills in the parts that repeat something: recorded exchanges, frames, and tables of operations and events. It is not part of the product, and no package depends on it.

```sh
cd tools/api-contract
bun install --frozen-lockfile --ignore-scripts
bun run check       # checks everything, changes nothing, exit code 1 if something is wrong
bun run examples    # writes the generated parts again
```

**After a change** of `openapi.yaml`, `packages/schema` or the simulation: `bun run examples`, look at the diff, `bun run check`.

**What is generated.** Everything else in `docs/api`, `examples/mock.ts` and `examples/settings.ts` included, is never touched.

- `examples/*.jsonl`, except `launcher.jsonl`
- `fields.md`, a short form of `openapi.yaml`
- in `openapi.yaml` the value of each named example. The name is that of an exchange in `src/session.ts`.
- in the Markdown files whatever stands between `<!-- generated: … -->` and `<!-- end of generated -->`. The text after the colon says what belongs there; `src/generated.ts` has the kinds.

**What is checked.**

| Check | Finds |
|---|---|
| Two YAML parsers, Redocly | Syntax, broken references, OpenAPI rules |
| Examples, exchanges, frames | Bodies, headers and status codes that the contract does not allow. Undocumented fields count as errors |
| Ledger behind the session | The simulation writes through the ledger of the kernel, and the kernel reads it back |
| `packages/schema` | Event types without a view, fields neither shown nor listed as left out, enumerations and patterns that differ |
| Prose | Names that do not exist, operations, codes and events nobody explains, broken section references and links. Tables that settle something, against the contract in both directions: errors, what became of a command, the statement, the meanings of `sign`, the lines of the launcher |
| Generated parts | Files edited by hand where they are generated |
| State behind the mock | `session.state.jsonl` against the recorded answers, and `affected` against the labels and bases that really change |
| Shipped mock | `examples/mock.ts` as launcher, under Node if there is one that runs TypeScript files, otherwise under Bun. Then a small client that knows only the documents plays the whole session against it: as recorded, with missing frames, and with lost answers, failed writes and restarts. Two more runs walk through the choice of models, from the first run on, and through an import with its consent and the files behind it. Every answer and frame is compared with the contract |
| Damage | Recorded answers are damaged in thousands of places. What is not noticed is a loose schema |
| Private data | Names, paths, email addresses, control characters, missing SPDX headers |

`src/session.ts` simulates the session. The answers about models it takes from `docs/api/examples/settings.ts`, which the mock uses, too. Its labels and projections are imitations and not a reference for the server.

The packages used here are pinned in `package.json` and `bun.lock` of this folder. The root type check covers these files without them, through `src/packages.d.ts`.
