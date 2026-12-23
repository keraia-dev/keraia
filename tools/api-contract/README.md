# Checks for the API contract

`docs/api` is written by hand. This folder checks it and fills in the parts that repeat something: recorded exchanges, frames, and tables of operations and events. It is not part of the product, and no package depends on it.

```sh
cd tools/api-contract
bun install --frozen-lockfile --ignore-scripts
bun run check       # checks everything, changes nothing, exit code 1 if something is wrong
bun run examples    # writes the generated parts again
```

**After a change** of `openapi.yaml`, `packages/schema` or the simulation: `bun run examples`, look at the diff, `bun run check`.

**What is generated.** Everything else in `docs/api` is never touched.

- `examples/*.jsonl`
- in `openapi.yaml` the value of each named example. The name is that of an exchange in `src/session.ts`.
- in the Markdown files whatever stands between `<!-- generated: … -->` and `<!-- end of generated -->`. The text after the colon says what belongs there; `src/generated.ts` has the kinds.

**What is checked.**

| Check | Finds |
|---|---|
| Two YAML parsers, Redocly | Syntax, broken references, OpenAPI rules |
| Examples, exchanges, frames | Bodies, headers and status codes that the contract does not allow. Undocumented fields count as errors |
| Ledger behind the session | The simulation writes through the ledger of the kernel, and the kernel reads it back |
| `packages/schema` | Event types without a view, fields neither shown nor listed as left out, enumerations and patterns that differ |
| Prose | Names that do not exist, operations, codes and events nobody explains, broken section references and links |
| Generated parts | Files edited by hand where they are generated |
| Replay | A mock server and a small client that know only the documents play the session, once with an event missing |
| Damage | Recorded answers are damaged in thousands of places. What is not noticed is a loose schema |
| Private data | Names, paths, email addresses, control characters, missing SPDX headers |

`src/session.ts` simulates the session. Its labels and projections are imitations and not a reference for the server.

The packages used here are pinned in `package.json` and `bun.lock` of this folder. The root type check covers these files without them, through `src/packages.d.ts`.
