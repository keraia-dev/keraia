// SPDX-License-Identifier: AGPL-3.0-only

// A server process in which a session asks a model as soon as the server is ready. Arguments: project folder, address of
// the vendor. Like src/main.ts it has no top-level await.

import { newUlid } from "@keraia/kernel/core";
import type { Parts, ServerOptions } from "../../src/app.ts";
import { createOutside } from "../../src/outside/index.ts";
import { createModels } from "../../src/outside/models.ts";
import type { CreateModule } from "../../src/ports/index.ts";
import { run } from "../../src/run.ts";
import { systemSeams } from "../../src/seams.ts";
import { modules, started } from "../life/modules.ts";
import { KEYS, ask } from "./support.ts";
import { anthropic } from "./wire.ts";

const [folder, url] = process.argv.slice(2) as [string, string];

/** In place of RUN. */
const asks: CreateModule = ({ clock, random, journal, calls, life }) => {
  const session = newUlid({ now: () => clock.now(), random });
  clock.after(1, () => {
    void journal.record((tx) => { tx.append(started(tx, session)); })
      .then(() => calls.call({ role: "generator", model: "main", session, request: ask, sources: [], signal: new AbortController().signal }))
      .catch((error: unknown) => { console.error(error); void life.stop("stopping"); });
  });
  return {};
};
const parts: Partial<Parts> = {
  modules: { ...modules, sessions: asks },
  outside: (around) => ({ ...createOutside(around), models: createModels({ ...around, site: { ...around.site, config: { ...around.site.config, models: { main: anthropic.config(url) } } } }, { ...KEYS }) }),
};
const options: Omit<ServerOptions, "folder"> = { version: "0.0.0-test", seams: systemSeams(), parts };
void run([folder], options);
