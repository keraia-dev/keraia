// SPDX-License-Identifier: AGPL-3.0-only

import type { CreateModule } from "../ports/index.ts";
import { documentRoutes } from "./documents.ts";
import { createEvidence } from "./evidence.ts";
import { projectRoutes } from "./project.ts";
import { queueRoutes } from "./queue.ts";
import { releaseRoutes } from "./releases.ts";
import { answers } from "./routes.ts";
import { searchRoutes } from "./searches.ts";
import { sessionRoutes } from "./sessions.ts";
import { sourceRoutes } from "./sources.ts";

export const createProjections: CreateModule = (core) => {
  const evidence = createEvidence(core);
  const answer = answers(core, evidence);
  return { recovery: [evidence.recovery], routes: { ...projectRoutes(answer, core), ...documentRoutes(answer), ...sessionRoutes(answer), ...sourceRoutes(answer), ...searchRoutes(answer), ...queueRoutes(answer), ...releaseRoutes(answer, core) } };
};
