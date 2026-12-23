// SPDX-License-Identifier: AGPL-3.0-only

// The API contract as the code uses it. types.ts and contract.json are generated from docs/api/openapi.yaml;
// nothing here is typed by hand a second time.

import source from "./contract.json" with { type: "json" };
import type { Operation, Schema } from "./schema.ts";
import type { ApiVersion, Operations } from "./types.ts";
import { Validator } from "./validate.ts";

export type * from "./schema.ts";
export type * from "./types.ts";
export { type CheckOptions, type Problem, Validator } from "./validate.ts";

export type OperationId = keyof Operations;
type OfKind<K> = { [Op in OperationId]: Operations[Op]["kind"] extends K ? Op : never }[OperationId];
export type CommandOperation = OfKind<"command">;
export type QueryOperation = OfKind<"query">;
export type Params<Op extends OperationId> = Operations[Op]["params"];
export type Body<Op extends OperationId> = Operations[Op]["body"];
export type Ok<Op extends OperationId> = Operations[Op]["ok"];

interface Contract {
  api: string;
  headers: Record<"client" | "key" | "cursor", Schema>;
  operations: readonly Operation[];
  schemas: Readonly<Record<string, Schema>>;
}

export const CONTRACT = source as unknown as Contract;
export const OPERATIONS: ReadonlyMap<OperationId, Operation> = new Map(CONTRACT.operations.map((operation) => [operation.id as OperationId, operation]));
export const contract: Validator = new Validator(CONTRACT.schemas);

const [, major, minor, stability] = /^(\d+)\.(\d+)\.\d+(?:-(preview))?$/.exec(CONTRACT.api)!;
export const API_VERSION: ApiVersion = { major: Number(major), minor: Number(minor), stability: stability ? "preview" : "stable" };
