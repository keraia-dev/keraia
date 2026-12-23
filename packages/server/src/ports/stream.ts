// SPDX-License-Identifier: AGPL-3.0-only

import type { Live } from "@keraia/host";
import type { Ulid } from "@keraia/schema";
import type { Job, LiveText, SessionActivity } from "../contract/index.ts";

/**
 * STREAM. The live side; ledger events arrive through `Writer.onDurable` and the status through `Life.onChange`.
 * The rules of `Live` hold for every method. No other module encodes a frame or holds a connection.
 */
export interface Feed extends Live {
  /** Each change of a job. The last one is kept for clients that come later, until its state is final. */
  job(job: Omit<Job, "result">): void;
  /** Text of the model call in progress of a session, cleaned and as far as streams may have it: `live` of `getSession`. */
  unfinished(session: Ulid): LiveText | undefined;
  /** The last state that `session` was told of a session that has not ended: `turn` and `waiting` of `getSession`. Optional until STREAM has it; READ then answers from the ledger alone. */
  activity?(session: Ulid): SessionActivity | undefined;
}
