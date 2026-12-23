// SPDX-License-Identifier: AGPL-3.0-only

// Calls a tool like RUN does, also in a process that has no test runner.

import type { Finish } from "@keraia/host";
import { newUlid, systemRuntime } from "@keraia/kernel/core";
import type { Core } from "../../src/ports/index.ts";
import { SESSION } from "./modules.ts";

export interface CallResult { content: string; output: Record<string, unknown> }

export async function callTool(core: Core, name: string, args: object, signal = new AbortController().signal): Promise<CallResult> {
  const tool = core.tools().find(({ spec }) => spec.name === name)!;
  const finish: Finish = await tool.run({ invocation: newUlid(systemRuntime), session: SESSION, arguments: args, signal });
  const { value } = await core.journal.record((tx) => finish(tx));
  return value as CallResult;
}
