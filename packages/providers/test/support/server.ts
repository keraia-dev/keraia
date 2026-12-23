// SPDX-License-Identifier: AGPL-3.0-only

// A local HTTP server that answers in the vendors' wire formats, so that the official SDKs and our
// reading of their streams are both under test.

import { type IncomingHttpHeaders, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface Seen {
  path: string;
  headers: IncomingHttpHeaders;
  body: Record<string, any>;
}
export type Answer = (response: ServerResponse, seen: Seen) => void;

export interface TestServer extends AsyncDisposable {
  url: string;
  seen: Seen[];
  /** Resolves when a client has closed a connection before its response was complete. */
  hungUp: Promise<void>;
}

export async function serve(...answers: Answer[]): Promise<TestServer> {
  const seen: Seen[] = [];
  const { promise: hungUp, resolve } = Promise.withResolvers<void>();
  const server = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => { text += chunk; });
    request.on("end", () => {
      const entry: Seen = { path: request.url ?? "", headers: request.headers, body: text === "" ? {} : JSON.parse(text) };
      seen.push(entry);
      response.on("close", () => { if (!response.writableEnded) resolve(); });
      (answers[Math.min(seen.length, answers.length) - 1] ?? json(500, {}))(response, entry);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, hungUp,
    async [Symbol.asyncDispose]() {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}

export const json = (status: number, body: unknown, headers: Record<string, string> = {}): Answer => (response) => {
  response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
};

export type SseEvent = Record<string, unknown> | "[DONE]";
/** `cut` drops the connection after the last event, `hold` leaves it open. */
export const sse = (events: readonly SseEvent[], end: "close" | "cut" | "hold" = "close"): Answer => (response) => {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) {
    const name = typeof event === "object" && typeof event["type"] === "string" ? `event: ${event["type"]}\n` : "";
    response.write(`${name}data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`);
  }
  if (end === "close") response.end();
  if (end === "cut") setTimeout(() => response.destroy(), 20);
};
