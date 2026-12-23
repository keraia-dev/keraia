// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from "node:crypto";
import type { Client } from "../../src/client/client.ts";
import type { LedgerEvent } from "../../src/contract/index.ts";

/** What two clients have to agree on, however their connections went. Events of history come without `affected`, live ones with it. */
export class Applied {
  readonly #hash = createHash("sha256");
  count = 0;

  add({ affected: _, ...event }: LedgerEvent): void {
    this.#hash.update(JSON.stringify(event));
    this.count++;
  }
  with({ cursor, instance, sessions, jobs, words }: Client): object {
    return { cursor, instance, sessions: [...sessions], jobs: [...jobs], words: [...words], count: this.count, hash: this.#hash.copy().digest("hex") };
  }
}
