// SPDX-License-Identifier: AGPL-3.0-only

// RUN. The commands about sessions. What a session does by itself is the loop of packages/host/src/loop.

import { recoverSessions } from "@keraia/host";
import { recordedConfig } from "@keraia/kernel/project";
import { endpointOf } from "@keraia/providers";
import type { CreateModule } from "../ports/index.ts";
import { createDesk } from "./desk.ts";
import { planRoutes } from "./plans.ts";
import { startRoutes } from "./starts.ts";
import { turnRoutes } from "./turns.ts";

export const createSessions: CreateModule = (core) => {
  const desk = createDesk(core);
  let isStarted = false;
  // Said again with each warning.
  core.life.onChange(({ state }) => {
    if (state !== "ready" || isStarted) return;
    isStarted = true;
    desk.loop.start();
  });
  return {
    routes: { ...startRoutes(desk), ...turnRoutes(desk), ...planRoutes(desk) }, recovery: [recoverSessions(desk.received)],
    offered: (hasSandbox) => desk.loop.toolsFor(recordedConfig(desk.site.config, endpointOf), hasSandbox).map(({ spec }) => spec.name),
  };
};
