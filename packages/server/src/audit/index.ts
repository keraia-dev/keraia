// SPDX-License-Identifier: AGPL-3.0-only

// AUDIT. The work itself is packages/host/src/verify: it judges what is written and what is handed in, and nobody has to
// ask for that. Here is the command of a person who wants an audit now.

import { VERIFIER_PROMPT, createSupport } from "@keraia/host";
import type { CreateModule } from "../ports/index.ts";
import { startAudit } from "./start.ts";

export const createAudit: CreateModule = (core) => {
  const { audits, recovery } = createSupport({ ...core, get config() { return core.site.config; } });
  return { routes: { startAudit: { command: startAudit(audits, core) } }, recovery, prompts: { checker: VERIFIER_PROMPT, auditor: VERIFIER_PROMPT } };
};
