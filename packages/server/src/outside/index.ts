// SPDX-License-Identifier: AGPL-3.0-only

// The ports that reach out of the process. Each belongs to the module that needs it first and is made by a factory in a
// file of its own in this folder. None of them starts anything before somebody uses it.

import type { Core } from "../ports/index.ts";
import { createChecker, localChecker } from "./checker.ts";
import { createExtractor, pythonWorkers } from "./extractor.ts";
import { createModels } from "./models.ts";
import { createServerNet } from "./net.ts";
import { type Look, createLook } from "./sandbox.ts";
import { createShell, sandboxed } from "./shell.ts";

export type Outside = Pick<Core, "models" | "net" | "extractor" | "shell" | "checker">;
/** What the settings and this start say. `socket` is where clients find this server; nothing we start may reach it. */
export interface Surroundings extends Pick<Core, "site" | "clock" | "random" | "steps" | "log" | "life" | "limits" | "blobs"> {
  readonly socket: string;
}

/** For app.ts. A test that replaces one of these gives `parts.outside` the whole object instead, and a test of the sandbox its own `find`. */
export function createOutside(surroundings: Surroundings, find?: Look): Outside {
  const { site } = surroundings;
  // One look for all three: a session that names a sandbox speaks for everything that reads its sources, too.
  const look = createLook(surroundings, find);
  return {
    models: createModels(surroundings), net: createServerNet(surroundings), shell: createShell(surroundings, sandboxed(site, undefined, look)),
    extractor: createExtractor(surroundings, pythonWorkers(site.root, look)), checker: createChecker(surroundings, localChecker(site.root, look)),
  };
}
