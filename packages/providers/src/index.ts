// SPDX-License-Identifier: AGPL-3.0-only

export * from "./types.ts";
export { type CreateOptions, createProvider } from "./create.ts";
export { ProviderConfigError } from "./failure.ts";
export * from "./catalog/index.ts";
export { type AskClientOptions, type Client, type ClientStatus, askClient, clientVersion, paidWith } from "./cli/status.ts";
export { familyOf, isSameModel } from "./models.ts";
export { recordedTurn } from "./protocols/record.ts";
export { type Patience, type StreamOptions, addUsage, withOwnIds } from "./stream.ts";
export { type Time, systemTime } from "./time.ts";
export { type Collected, Collector, DEFAULT_RETRY, type ModelResponse, type RespondOptions, type ResponseEvent, type RetryPolicy, collect, respond } from "./retry.ts";
export { type AnswerSchema, type Ask, FAILURE_REASON, type Judge, type RoleCall, type RoleFailure, type RoleQuestion, type RoleResult, askRole, callRole } from "./role.ts";
export { type FauxOptions, type FauxProvider, type FauxScript, type FauxStep, type FauxTurn, faux } from "./faux.ts";
