// SPDX-License-Identifier: AGPL-3.0-only

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateContract } from "./contract-source.ts";

const files = generateContract();
for (const [name, text] of files) writeFileSync(join(import.meta.dirname, "../src/contract", name), text);
console.log(`wrote ${[...files.keys()].join(", ")} to src/contract`);
