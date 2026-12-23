// SPDX-License-Identifier: AGPL-3.0-only

// Writes the tables and test vectors of the bundle format: `node packages/audit/scripts/conformance.ts`.

import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canReadConstants, conformance } from "./conformance/index.ts";

if (!canReadConstants) throw new Error("only Node can read the constants of the kernel out of its modules; run this with node");

const root = join(import.meta.dirname, "../../../conformance");
const files = await conformance();
for (const folder of ["tables", "vectors"]) {
  mkdirSync(join(root, folder), { recursive: true });
  for (const name of readdirSync(join(root, folder))) if (!files.has(`${folder}/${name}`)) rmSync(join(root, folder, name));
}
for (const [path, content] of files) writeFileSync(join(root, path), content);
console.log(`wrote ${files.size} files to conformance/`);
