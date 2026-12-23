// SPDX-License-Identifier: AGPL-3.0-only

// Agents that talk to each other (docs/agents/design.md, section 5). The writer asks another model through one tool. The
// question opens a session of the same loop beside the document, and its answer comes back as the result of the tool.
// Nothing that is said here is evidence: a passage that the kernel shows again can be cited, the words around it cannot.

export { COLLEAGUE_PROMPT, colleaguePrompt } from "./prompt.ts";
