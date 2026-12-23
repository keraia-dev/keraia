// SPDX-License-Identifier: AGPL-3.0-only

import type { EventType } from "@keraia/schema";

/** The part of JSON Schema that the contract uses. The generator stops at any other keyword. */
export interface Schema {
  /** Name of a schema of the contract. */
  $ref?: string;
  type?: string | readonly string[];
  const?: unknown;
  enum?: readonly unknown[];
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  items?: Schema;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  properties?: Readonly<Record<string, Schema>>;
  required?: readonly string[];
  additionalProperties?: false;
  allOf?: readonly Schema[];
  oneOf?: readonly Schema[];
  not?: Schema;
  default?: unknown;
}

export interface Param {
  name: string;
  in: "path" | "query";
  required: boolean;
  schema: Schema;
}

/** One route of the contract, as data. */
export interface Operation {
  id: string;
  method: string;
  /** With `{name}` for a path parameter. */
  path: string;
  /** Whether the command counts as the will of the person (`x-keraia-acts-as`). */
  actsAsHuman: boolean;
  /** May also use the reserved slots when all others are taken. */
  reserved: boolean;
  /** Whether the answer has an `ETag` and may be 304. */
  etag: boolean;
  params: readonly Param[];
  /** Schema of the body; `null` for a query. */
  body: string | null;
  ok: { status: number; media: string; schema: string | null };
  /** The codes this operation may answer, with their status. */
  errors: Readonly<Record<string, number>>;
  /** Every event type the command or its job may record. */
  events: readonly EventType[];
}
