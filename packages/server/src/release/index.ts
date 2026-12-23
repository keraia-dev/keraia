// SPDX-License-Identifier: AGPL-3.0-only

// RELEASE. What a person does with a release: startRelease and signRelease. The gate and the signature themselves are in
// packages/host/src/release, and READ shows them. The bundle behind a signature comes from BUNDLE.

import { Gates, Retractions, presentOf } from "@keraia/host";
import { registryKeys } from "@keraia/host/sources";
import type { CreateModule } from "../ports/index.ts";
import { finishOnStart, signatureJob } from "./finish.ts";
import { signRelease } from "./sign.ts";
import { startRelease } from "./start.ts";

export const createRelease: CreateModule = (core) => {
  core.jobs.recall?.(signatureJob);
  const retractions = new Retractions(core, () => registryKeys(core.site.config));
  const gates = new Gates({ ...core, get config() { return core.site.config; }, builder: core.outputs, present: () => presentOf(core.site.root, core.clock) }, retractions);
  return { routes: { startRelease: { command: startRelease(gates, core) }, signRelease: { command: signRelease(core) } }, recovery: [finishOnStart(core)] };
};
