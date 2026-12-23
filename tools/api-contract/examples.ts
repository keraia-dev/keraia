// SPDX-License-Identifier: AGPL-3.0-only

// Writes the generated parts of docs/api again: fixture files, example values in openapi.yaml, marked blocks in the
// Markdown files. Nothing else in these files is touched. Run it after a change of the contract or the simulation.

import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DOCS, readDoc } from "./src/contract.ts";
import { generatedFiles } from "./src/generated.ts";

let changed = 0;
for (const [name, content] of generatedFiles()) {
  if (existsSync(join(DOCS, name)) && readDoc(name) === content) continue;
  writeFileSync(join(DOCS, name), content);
  console.log(`updated docs/api/${name}`);
  changed++;
}
if (changed === 0) console.log("docs/api is up to date");
