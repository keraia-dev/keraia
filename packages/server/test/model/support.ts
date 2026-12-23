// SPDX-License-Identifier: AGPL-3.0-only

// The real server with the real calls and the real adapters. Only the vendors are ours (./wire.ts), and the time.

import type { Projection } from "@keraia/kernel/core";
import type { Collected, ModelConfig, ModelRequest } from "@keraia/providers";
import type { LedgerEvent } from "@keraia/schema";
import { type CallPorts, createModelCalls } from "../../../host/src/calls/index.ts";
import { LIMITS } from "../../src/limits.ts";
import { createOutside } from "../../src/outside/index.ts";
import { createModels } from "../../src/outside/models.ts";
import type { ModelCall, ModelCallEnd, ModelCalls, Models } from "../../src/ports/index.ts";
import { type TestServer, startTestServer } from "../support/server.ts";

/** Invented. */
export const KEYS = { ANTHROPIC_API_KEY: "sk-ant-api03-INVENTED0123456789", OPENAI_API_KEY: "sk-proj-INVENTED0123456789" };

/** For every test: they wait for what happens and not for times, and a busy machine may take long. */
export const calm = { timeout: 60_000 };

export const ask: ModelRequest = { system: "You write.", messages: [{ role: "user", text: "Go" }] };

export interface ModelServer extends TestServer {
  readonly ports: CallPorts;
  readonly calls: ModelCalls;
  /** A call with everything filled in. */
  call(model: string, more?: Partial<ModelCall>): Promise<ModelCallEnd>;
  /** What the calls have recorded: the events of the type, in their order. */
  recorded<T extends "model.requested" | "model.responded">(type: T): LedgerEvent<T>[];
  /**
   * Lets the time of the server pass until `work` is over, but only while no request is open. Otherwise the limits of an
   * open one would race against the real time that the network or a program needs, and lose on a busy machine.
   */
  pass<T>(work: Promise<T>, step?: number): Promise<T>;
}

export interface ModelOptions {
  root?: string;
  /** What stands under `[models]`. */
  configs?: Readonly<Record<string, ModelConfig>>;
  env?: Record<string, string>;
  /** In place of all that. */
  models?: Models;
}

export async function startModels({ root, configs = {}, env = KEYS, models }: ModelOptions): Promise<ModelServer> {
  let ports!: CallPorts;
  let calls!: ModelCalls;
  const server = await startTestServer({
    ...(root !== undefined && { root }),
    parts: {
      outside: (around) => ({ ...createOutside(around), models: models ?? createModels({ ...around, site: { ...around.site, config: { ...around.site.config, models: { ...configs } } } }, { ...env }) }),
      createCalls(given) {
        ports = given;
        const made = createModelCalls(given, LIMITS);
        calls = made;
        return made;
      },
    },
  });
  const never = new AbortController().signal;
  return {
    ...server, ports, calls,
    call: (model, more) => calls.call({ role: "generator", model, request: ask, sources: [], signal: never, ...more }),
    recorded: <T extends "model.requested" | "model.responded">(type: T) => server.records.history.after(-1, Number.POSITIVE_INFINITY).filter((event) => event.type === type) as LedgerEvent<T>[],
    async pass(work, step = 1_000) {
      let over = false;
      const done = work.finally(() => { over = true; });
      done.catch(() => {});
      while (!over) {
        await breathe(1);
        if (!over && server.records.history.read((state) => state.of(openRequests).count) === 0) server.seams.clock.advance(step);
      }
      return done;
    },
  };
}

const openRequests: Projection<{ count: number }> = {
  init: () => ({ count: 0 }),
  on: { "model.requested": (state) => { state.count += 1; }, "model.responded": (state) => { state.count -= 1; } },
};

/** Real time for the network and the disk, while the time of the server stands still. */
export const breathe = (ms = 5): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Real time as well, until something has happened. */
export async function until(what: string, holds: () => boolean): Promise<void> {
  for (let left = 2_000; !holds(); left -= 1) {
    if (left === 0) throw new Error(`not in time: ${what}`);
    await breathe();
  }
}

export const failure = (outcome: Collected) => {
  if (outcome.ok) throw new Error(`the call went well: ${JSON.stringify(outcome.response)}`);
  return outcome.error;
};
