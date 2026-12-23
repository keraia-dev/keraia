// SPDX-License-Identifier: AGPL-3.0-only

// What the commands of RUN share: the loop, the settings a session is bound to, and the texts of the ledger.

import { type Loop, type LoopOptions, createLoop, roleOf, sessionsState } from "@keraia/host";
import { BlobStore } from "@keraia/kernel/core";
import { type ReadText, readFrom } from "@keraia/kernel/document";
import { projectPaths } from "@keraia/kernel/project";
import type { Ulid } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { Core, State } from "../ports/index.ts";
import { PrivateSettings, changes, lacking, offer, rolesOf } from "./settings.ts";

export interface SessionDesk extends Pick<Core, "site" | "life" | "limits" | "journal" | "history" | "clock" | "random"> {
  readonly core: Core;
  readonly loop: Loop;
  readonly options: LoopOptions;
  readonly received: number;
  readonly secrets: PrivateSettings;
  readonly read: ReadText;
  /** Refuses with `settings_changed` if this server does not offer what the session was begun with. `pick` finds the session, or refuses. */
  isCurrent(pick: (state: State) => Ulid): Promise<void>;
  /** The session was begun by this process, so there is nothing to compare. */
  isOurs(session: Ulid): void;
}

export function createDesk(core: Core): SessionDesk {
  const { site, life, limits, journal, history, clock, random } = core;
  const received = site.received ? Number.parseInt(site.received.until, 10) : -1;
  const options: LoopOptions = { limits: { steps: limits.sessionSteps, sessionsRunning: limits.published.sessionsRunning, linesPerSection: limits.linesPerSection }, registries: site.config.sources.registries, received };
  const loop = createLoop(core, options);
  const secrets = new PrivateSettings(site);
  // Reading only. What is stored goes through the commit.
  const read = readFrom(new BlobStore(projectPaths(site.root).blobs));
  /** As long as the settings in force are the same, one look at each session is enough. */
  const compared = new Set<Ulid>();
  let comparedWith = site.config;
  return {
    core, site, life, limits, journal, history, clock, random, loop, options, received, secrets, read,
    async isCurrent(pick) {
      const session = journal.read(pick);
      if (comparedWith !== site.config) {
        compared.clear();
        comparedWith = site.config;
      }
      if (compared.has(session)) return;
      const [roles, record] = journal.read((state) => [rolesOf(state, session), state.of(sessionsState).sessions.get(session)!]);
      const gone = lacking(site.config, roles);
      if (gone.length > 0) throw refuse("settings_changed", { changed: gone });
      const now = await offer(core, loop, roles, roleOf(record));
      const changed = journal.read((state) => changes(state, state.of(sessionsState).sessions.get(session)!, now, site.policy, read));
      const all = [...new Set([...changed, ...secrets.changes(record.asker?.session ?? session, roles)])].sort();
      if (all.length > 0) throw refuse("settings_changed", { changed: all });
      if (now.of === site.config) compared.add(session);
    },
    isOurs: (session) => { compared.add(session); },
  };
}
