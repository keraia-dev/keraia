// SPDX-License-Identifier: AGPL-3.0-only

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { generateSchemas } from "../src/generate.ts";

const root = join(import.meta.dirname, "../../../schema");
for (const folder of ["events", "entities"]) rmSync(join(root, folder), { recursive: true, force: true });
const files = generateSchemas();
for (const [path, text] of files) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
console.log(`wrote ${files.size} schemas to schema/`);
