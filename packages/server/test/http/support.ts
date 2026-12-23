// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Parts } from "../../src/app.ts";
import { type CommandOperation, OPERATIONS, type OperationId } from "../../src/contract/index.ts";
import { createHttp } from "../../src/http/index.ts";
import { match } from "../../src/http/router.ts";
import type { CommandHandler, Routes } from "../../src/ports/index.ts";
import { type TestServer, startTestServer } from "../support/server.ts";
import { type Target, freePort } from "./wire.ts";

type Options = NonNullable<Parameters<typeof startTestServer>[0]>;

/**
 * Routes in place of modules that do not exist yet, or beside those that do. `calls` has the operation of every request
 * that got past HTTP, so a test can say that a refused one did not. The harmless request of `exchange` is not counted.
 */
export function fakes(routes: Routes = {}, calls: OperationId[] = []): Partial<Parts> {
  const counted = (id: OperationId, route: any): unknown => {
    if (id === "getCapabilities") return route;
    const kind = ["read", "answer", "respond"].find((name) => name in route);
    if (kind) return { [kind]: (...args: unknown[]) => { calls.push(id); return route[kind](...args); } };
    const command = route.command as CommandHandler<CommandOperation>;
    return { command: { ...command, decide: (...args: Parameters<typeof command.decide>) => { calls.push(id); return command.decide(...args); } } };
  };
  return {
    createHttp(deps) {
      const http = createHttp(deps);
      return {
        ...http,
        open: (app) => http.open({ ...app, routes: Object.fromEntries(Object.entries({ ...app.routes, ...routes }).map(([id, route]) => [id, counted(id as OperationId, route)])) as Routes }),
      };
    },
  };
}

/** A trivial route for every operation of the contract, so that what HTTP does can be seen for all of them. */
export const EVERY_ROUTE = Object.fromEntries([...OPERATIONS.values()].filter(({ id }) => id !== "getHealth" && id !== "getCapabilities").map(({ id, body, ok }) => [
  id, body !== null ? { command: { decide: () => ({ changed: false, body: {} }), answer: () => ({}) } } : ok.media === "application/json" ? { answer: () => ({}) } : { respond: () => new Response("bytes") },
])) as Routes;

export interface PortServer extends TestServer {
  readonly port: number;
  readonly token: string;
  /** Headers of a request on the port that nothing is wrong with. */
  readonly good: { readonly Host: string; readonly Authorization: string };
  readonly target: Target;
}

/** What `server.json` says about the port, as a client reads it. */
export function endpointOf(root: string): { url: string; tokenFile: string } | undefined {
  const { endpoints } = JSON.parse(readFileSync(join(root, ".keraia/run/server.json"), "utf8")) as { endpoints: { transport: string; url: string; tokenFile: string }[] };
  return endpoints.find(({ transport }) => transport === "tcp");
}

/** The real server on its socket and on a port, with the token from the file a client would read. */
export async function startOnPort({ origins, ...options }: Omit<Options, "tcp"> & { origins?: readonly string[] } = {}): Promise<PortServer> {
  const port = await freePort();
  const server = await startTestServer({ ...options, tcp: { port, ...(origins && { origins }) } });
  const token = readFileSync(endpointOf(server.root)!.tokenFile, "utf8");
  const good = { Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token}` };
  return { ...server, port, token, good, target: { port, good } };
}

export interface Example { readonly id: CommandOperation; readonly method: string; readonly path: string; readonly body: Record<string, unknown> }

const recorded = ["session.http.jsonl", "more.http.jsonl"].flatMap((file) => readFileSync(join(import.meta.dirname, "../../../../docs/api/examples", file), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { request: { method: string; path: string; body?: Record<string, unknown> }; response: { status: number } }));

/** One accepted request for each command, from the recorded examples of the contract. */
export const COMMANDS: readonly Example[] = [...OPERATIONS.values()].filter(({ body }) => body !== null).map(({ id }) => {
  for (const { request: { method, path, body }, response: { status } } of recorded) {
    const matched = match(method, path);
    if (status < 300 && matched && "operation" in matched && matched.operation.id === id) return { id: id as CommandOperation, method, path, body: body ?? {} };
  }
  throw new Error(`docs/api/examples has no accepted ${id}`);
});
