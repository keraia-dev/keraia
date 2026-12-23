// SPDX-License-Identifier: AGPL-3.0-only

import type { ModelCall, Recovery, State, Tool } from "@keraia/host";
import type { Role } from "@keraia/schema";
import type { CommandOperation, Cursor, Ok, OperationId, Params, QueryOperation } from "../contract/index.ts";
import type { Bundles } from "./bundles.ts";
import type { CommandHandler } from "./commands.ts";

type Without<T, K extends string> = T extends unknown ? Omit<T, K> : never;
export type QueryBody<Op extends QueryOperation> = Without<Ok<Op>, "cursor">;

export interface QueryRequest<Op extends QueryOperation> {
  /** Decoded once and checked against the contract; defaults are filled in. */
  readonly params: Params<Op>;
}

/** An answer made from the ledger. READ runs it and adds `cursor`. */
export interface Projected<Op extends QueryOperation> {
  /**
   * One position, no `await`, no side effect. Return the body, or `later` when stored bytes are needed for it; `later`
   * must use only what it copied, because the state has moved on by then. Throw a `Refusal` such as `not_found`.
   */
  read(state: State, request: QueryRequest<Op>): QueryBody<Op> | { later(): Promise<QueryBody<Op>> };
}
/** An answer about the server itself, without a position in the ledger. */
export interface Plain<Op extends QueryOperation> {
  answer(request: QueryRequest<Op>): Ok<Op> | Promise<Ok<Op>>;
}
/** The stream and stored bytes. HTTP adds the common headers and does not look at the body. */
export interface Raw<Op extends QueryOperation> {
  respond(request: QueryRequest<Op> & { readonly headers: Headers; readonly signal: AbortSignal }): Response | Promise<Response>;
}

export type Route<Op extends OperationId> =
  Op extends CommandOperation ? { readonly command: CommandHandler<Op, any> }
  : Op extends QueryOperation ? (Ok<Op> extends Response ? Raw<Op> : Projected<Op> | Plain<Op>)
  : never;

/** What a module contributes. An operation of the contract without a route answers 501 and is missing in `getCapabilities`. */
export type Routes = { readonly [Op in OperationId]?: Route<Op> };

/** What the composition root asks of every module that serves operations. */
export interface Module {
  readonly routes?: Routes;
  readonly recovery?: readonly Recovery[];
  /** For the generator. RUN gets them through `Core.tools`, chooses by the settings and puts its gate in front. */
  readonly tools?: readonly Tool[];
  /** From RUN alone: names of the tools that a session gets that begins now, those of RUN among them. */
  offered?(hasSandbox: boolean): readonly string[];
  /** From BUNDLE alone. RELEASE gets it through `Core.bundles`. */
  readonly bundles?: Bundles;
  /** The texts with which this module asks roles of its own. RUN records them with every session, and one session has one text per role (H17). */
  readonly prompts?: Partial<Readonly<Record<Exclude<Role, "generator">, string>>>;
  /**
   * Asked before every call of a model, whoever makes it, and before anything is recorded or sent. SETTINGS throws
   * `Refusal("not_configured")` when the model is not what the person has agreed to (SETTINGS-15, -21).
   */
  admit?(call: Pick<ModelCall, "role" | "model" | "session">): Promise<void> | undefined;
}

/** READ. Runs the answers of all modules, so that load limits, sharing and `ETag` are in one place. */
export interface Queries {
  /** Names the rules by which labels, checks and the render model are computed. Part of every validator. */
  readonly projection: string;
  /** `signal` fires when the client has left: an answer that nobody has begun yet and nobody else waits for is then not made. */
  run<Op extends QueryOperation>(route: Projected<Op>, operation: Op, request: QueryRequest<Op>, signal?: AbortSignal): Promise<{ body: QueryBody<Op> & { cursor: Cursor }; etag?: string }>;
}
