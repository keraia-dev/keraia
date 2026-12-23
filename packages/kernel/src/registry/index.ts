// SPDX-License-Identifier: AGPL-3.0-only

export * from "./text.ts";
export * from "./title.ts";
export * from "./names.ts";
export * from "./venues.ts";
export * from "./work.ts";
export { type Question, type Request, type DoiRegistry, type TitleRegistry, type SearchRegistry, CSL_TYPE, isAwkward, questionOf, requestFor } from "./questions.ts";
export { type Answer, readAnswer } from "./answers.ts";
export { Answers, Inquiry, type Lookup } from "./inquiry.ts";
export * from "./identity.ts";
export * from "./status.ts";
export * from "./snapshot.ts";
export * from "./entry.ts";
export { type SourceChecks, type SourceDescription, cslOf, deriveSource, deriveSourceChecks } from "./source.ts";
