// SPDX-License-Identifier: AGPL-3.0-only

import type { HostPorts, Tool } from "@keraia/host";
import type { Ulid } from "@keraia/schema";
import type { Limits } from "../limits.ts";
import type { Bundles } from "./bundles.ts";
import type { BlobFiles, History } from "./ledger.ts";
import type { Life } from "./life.ts";
import type { Module, Queries } from "./routes.ts";
import type { ServerJobs } from "./jobs.ts";
import type { Outputs } from "./outputs.ts";
import type { Changeover } from "./settings.ts";
import type { Site } from "./start.ts";
import type { Feed } from "./stream.ts";

/**
 * Everything app.ts can give to a module that serves operations. Name what you need, `Pick<Core, "history" | "clock">`,
 * so that a test can build it. `Writer` and `Commands` are not here: changes go through a `CommandHandler` or the
 * `journal`.
 */
export interface Core extends HostPorts {
  readonly limits: Limits;
  readonly site: Site;
  /** ID of event 0. */
  readonly project: Ulid;
  readonly instance: Ulid;
  readonly history: History;
  readonly blobs: BlobFiles;
  readonly queries: Pick<Queries, "projection">;
  readonly live: Feed;
  readonly life: Life;
  readonly jobs: ServerJobs;
  readonly outputs: Outputs;
  readonly changeover: Changeover;
  /** What the modules offer to the generator. Complete once all of them exist, so ask when a session needs it and not in `create`. */
  tools(): readonly Tool[];
  /** Names of the tools that a session gets that begins now, by the settings in force, under the same condition. */
  offered(hasSandbox: boolean): readonly string[];
  /** The prompts of the other roles, under the same condition. */
  prompts(): NonNullable<Module["prompts"]>;
  /** Whoever writes bundles, under the same condition. `undefined` as long as no module does. */
  bundles(): Bundles | undefined;
}

/** The `create` of each module folder that serves operations or has something to recover. */
export type CreateModule = (core: Core) => Module;
