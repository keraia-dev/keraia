// SPDX-License-Identifier: AGPL-3.0-only

// A host that ends in the middle of an answer: see cli.test.ts. Its argument is the confinement of the client.

import type { Confinement } from "../../src/cli/confine.ts";
import { createProvider } from "../../src/index.ts";

for await (const event of createProvider({ provider: "claude-cli", model: "claude-opus-5-6" }, { confinement: JSON.parse(process.argv[2]!) as Confinement }).stream({ system: "You write.", messages: [{ role: "user", text: "Private" }] })) {
  if (event.type === "text_delta") process.exit(7);
  if (event.type === "stop") console.error(event);
}
