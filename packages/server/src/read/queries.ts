// SPDX-License-Identifier: AGPL-3.0-only

// READ. Runs the answers of all modules. One place decides which position an answer has, who shares it, how many heavy ones
// run at once, whether it is fit to be sent, and by which validator a client recognises it.

import { hashJson } from "@keraia/kernel/core";
import type { Sha256 } from "@keraia/schema";
import { type Document, OPERATIONS, type Project, type QueryOperation, contract } from "../contract/index.ts";
import { type Clock, type History, type Life, type Log, type Projected, type Queries, type QueryBody, type QueryRequest, type Steps, cursorOf } from "../ports/index.ts";
import { refuse } from "../codes.ts";
import type { Limits } from "../limits.ts";
import { LedgerMoves } from "./draft.ts";
import { PROJECTION } from "./version.ts";

/** Answers over whole documents. Few of them run at a time, so that the ones a person waits for find the process free. */
const HEAVY: ReadonlySet<QueryOperation> = new Set<QueryOperation>(["listDocuments", "getDocument", "renderDocument", "listClaims", "getClaim", "listSources", "getSource", "listQueue", "getRelease", "getProject", "listLedgerEvents"]);
/** `getDocument` also speaks of the files in `out/` and of the age of a gate, `getProject` of policy.toml. These change without an event. */
const BEYOND_THE_LEDGER: ReadonlySet<QueryOperation> = new Set<QueryOperation>(["getDocument", "getProject"]);

/** Answers about something that never changes, so the contract gives them no position. */
const WITHOUT_CURSOR: ReadonlySet<QueryOperation> = new Set<QueryOperation>(["getFragment", "listLedgerEvents"]);

/** Finished answers of the present position, for clients that ask for the same one after the other. */
const ANSWER_BYTES_HELD = 32 * 1024 * 1024;

export interface QueryDeps {
  /** Throws until the ledger is open; before that only `projection` is asked for. */
  readonly history: () => History;
  readonly clock: Pick<Clock, "turn">;
  readonly steps: Pick<Steps, "reach">;
  readonly log: Log;
  readonly life: Pick<Life, "yields">;
  readonly limits: Pick<Limits, "heavyReads" | "heavyReadsWaiting">;
  /** Another one than that of this program is for tests of what happens after an update. */
  readonly projection?: string;
}

type Finished = Awaited<ReturnType<Queries["run"]>>;

interface Shared {
  readonly answer: Promise<Finished>;
  /** Position of the ledger, as soon as the answer has one. Before that it may still serve everybody who asks. */
  at?: Sha256;
  /** Size of the answer, if it is kept after the last client has it. */
  bytes?: number;
  clients: number;
  /** Gives up the place in the line. False if the work has begun, and then it is finished. */
  leave(): boolean;
}

export function createQueries({ history, clock, steps, log, life, limits, projection = PROJECTION }: QueryDeps): Queries {
  const shared = new Map<string, Shared>();
  const rules = hashJson(projection).slice(7, 15);
  const line: { go(): void }[] = [];
  let running = 0;
  let held = 0;

  /** Waits for a slot. The one who leaves hands it on. */
  function slot(entry: Shared): Promise<void> {
    if (life.yields("requests") || (running >= limits.heavyReads && line.length >= limits.heavyReadsWaiting)) throw refuse("overloaded");
    if (running < limits.heavyReads) {
      running++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const place = { go: resolve };
      line.push(place);
      entry.leave = () => {
        const at = line.indexOf(place);
        if (at === -1) return false;
        line.splice(at, 1);
        reject(refuse("overloaded"));
        return true;
      };
    });
  }
  function free(): void {
    const next = line.shift();
    if (next) next.go();
    else running--;
  }

  async function answer(route: Projected<QueryOperation>, operation: QueryOperation, request: QueryRequest<QueryOperation>, entry: Shared): Promise<Finished> {
    const heavy = HEAVY.has(operation);
    if (heavy) {
      await slot(entry);
      // Between two heavy answers everybody else gets a turn: a decision, a stop, a frame.
      await clock.turn();
    }
    try {
      await steps.reach("read.begin");
      const { head, result } = await taken(route, request, entry).catch(async (error: unknown) => {
        if (!(error instanceof LedgerMoves)) throw error;
        // Once: if the ledger cannot take the loss down either, there is no true answer.
        await error.moved;
        return taken(route, request, entry);
      });
      const cursor = cursorOf(head);
      const body = { ...result, ...(!WITHOUT_CURSOR.has(operation) && { cursor }) } as Finished["body"];
      check(operation, body);
      const { etag } = OPERATIONS.get(operation)!;
      return { body, ...(etag && { etag: `W/"${cursor}.${rules}${BEYOND_THE_LEDGER.has(operation) ? `.${outside(body)}` : ""}"` }) };
    } finally {
      if (heavy) free();
    }
  }

  /** The answer at the present position, with everything that had to be read for it. */
  async function taken(route: Projected<QueryOperation>, request: QueryRequest<QueryOperation>, entry: Shared) {
    const { head, result } = history().read((state) => ({ head: state.head, result: route.read(state, request) }));
    entry.at = head.hash;
    await steps.reach("read.taken");
    return { head, result: isLater(result) ? await result.later() : result };
  }

  /** An answer that the contract does not know is a fault of ours, and a client may read a missing label as a good one (READ-03). */
  function check(operation: QueryOperation, body: object): void {
    const { schema } = OPERATIONS.get(operation)!.ok;
    const [problem] = schema === null ? [] : contract.problems(schema, body);
    if (!problem) return;
    log.write("error", "answer_invalid", { operation, path: problem.path });
    throw new Error(`the answer to ${operation} does not match the contract`);
  }

  /** Forgets what belongs to an earlier position, and the oldest answers when there are too many. */
  function tidy(now: Sha256): void {
    for (const [key, { at, bytes }] of shared) {
      if (bytes === undefined || (at === now && held <= ANSWER_BYTES_HELD)) continue;
      shared.delete(key);
      held -= bytes;
    }
  }

  function begin(route: Projected<QueryOperation>, operation: QueryOperation, request: QueryRequest<QueryOperation>, key: string): Shared {
    const entry: Shared = { answer: undefined as never, clients: 0, leave: () => false };
    const finished = answer(route, operation, request, entry).then((made) => {
      if (shared.get(key) !== entry) return made;
      shared.delete(key);
      if (made.etag !== undefined && !BEYOND_THE_LEDGER.has(operation)) {
        entry.bytes = JSON.stringify(made.body).length;
        held += entry.bytes;
        shared.set(key, entry);
        tidy(entry.at!);
      }
      return made;
    }, (error: unknown) => {
      if (shared.get(key) === entry) shared.delete(key);
      throw error;
    });
    Object.assign(entry, { answer: finished });
    shared.set(key, entry);
    return entry;
  }

  return {
    projection,
    async run<Op extends QueryOperation>(route: Projected<Op>, operation: Op, request: QueryRequest<Op>, signal?: AbortSignal) {
      if (signal?.aborted) throw refuse("overloaded");
      const now = history().head.hash;
      const key = JSON.stringify([operation, Object.entries(request.params).sort(([a], [b]) => (a < b ? -1 : 1))]);
      tidy(now);
      const known = shared.get(key);
      const entry = known && (known.at === undefined || known.at === now) ? known : begin(route as unknown as Projected<QueryOperation>, operation, request as unknown as QueryRequest<QueryOperation>, key);
      entry.clients++;
      // Whoever asks after the last one has left begins anew.
      const gone = () => { if (--entry.clients === 0 && entry.leave() && shared.get(key) === entry) shared.delete(key); };
      signal?.addEventListener("abort", gone, { once: true });
      try {
        return (await entry.answer) as { body: QueryBody<Op> & { cursor: string }; etag?: string };
      } finally {
        signal?.removeEventListener("abort", gone);
      }
    },
  };
}

const outside = (body: object): string => {
  const { output, release, policy } = body as Partial<Document & Project>;
  return hashJson({ output: output ?? null, release: release ?? null, policy: policy ?? null }).slice(7, 15);
};

const isLater = <Op extends QueryOperation>(result: QueryBody<Op> | { later(): Promise<QueryBody<Op>> }): result is { later(): Promise<QueryBody<Op>> } =>
  typeof (result as Partial<{ later: unknown }>).later === "function";
