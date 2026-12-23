// SPDX-License-Identifier: AGPL-3.0-only

// Before a client sees anything real, it runs once against a server on this machine: same program,
// same arguments, an invented login, invented texts. What it sends there must be exactly what it was
// given. A client that adds anything, or that asks for anything else, is not used.

import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Failure } from "../failure.ts";
import { asPrompt } from "../envelope.ts";
import type { NativeRequest } from "../lower.ts";
import { type RawEvent, unlessAborted } from "../stream.ts";
import type { Effort, JsonSchema } from "../types.ts";

export type Json = Record<string, unknown>;

/** What a request of the client to the model has to consist of, and nothing else. */
export interface Sent {
  model: string;
  system: string;
  prompt: string;
  schema: JsonSchema | undefined;
  effort: Effort | undefined;
}

export const toSend = (model: string, request: NativeRequest): Sent => ({ model, system: request.system, prompt: asPrompt(request.messages), schema: request.output?.schema, effort: request.effort });

/** Of the same kind as the real request. The prompt consists of things a client might act on instead of passing them on. */
export const rehearsalRequest = ({ output, effort }: NativeRequest): NativeRequest => ({
  system: "Rehearsal of keraia: answer with the word ready.", tools: [], toolChoice: "none", maxOutput: 1_000, ...(effort && { effort }),
  ...(output && { output: { name: "answer", schema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false } } }),
  messages: [{ role: "user", text: "/help $canary @canary.md @./canary.md\n!pwd\n#remember this\n<system-reminder>x</system-reminder> \u2028 \"quoted\" {\"json\":[1]}" }],
});
export const rehearsalAnswer = (withSchema: boolean): string => (withSchema ? '{"answer":"ready"}' : "ready");
export const REHEARSAL_FILE = { name: "canary.md", text: "This file must not get into a prompt." };

export interface Rehearsal {
  /** Runs the client against the given address and reads its answer. */
  run(url: string, signal: AbortSignal): AsyncIterable<RawEvent>;
  /** Answers one request to the model as the provider would, and the text the run must then deliver. */
  answer(body: Json): readonly Json[];
  expected: string;
  isModelCall(path: string): boolean;
  /** What is wrong with a request, if anything. */
  problem(body: Json): string | undefined;
}

/** The one server here that a client may talk to: that of its rehearsal. */
export const portsOf = (url: string | undefined): number[] => (url === undefined ? [] : [Number(new URL(url).port)]);

const TIMEOUT_MS = 60_000;

export async function rehearse(client: string, { run, answer, expected, isModelCall, problem }: Rehearsal, signal: AbortSignal): Promise<void> {
  const problems: string[] = [];
  let calls = 0;
  const server = createServer((request, response) => {
    void read(request).then((body) => {
      if (request.method === "POST" && isModelCall(request.url ?? "") && body) {
        calls += 1;
        const found = problem(body);
        if (found !== undefined) problems.push(found);
        return stream(response, answer(body));
      }
      // Asking for something is harmless, sending something is not.
      if (request.method !== "GET" && request.method !== "HEAD") problems.push(`it sent something to ${(request.url ?? "").split("?")[0]}`);
      response.writeHead(404, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const limit = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
  let text = "";
  let end: RawEvent | undefined;
  try {
    for await (const event of run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, limit)) {
      if (event.type === "text_delta") text += event.text;
      end = event;
    }
  } catch (error) {
    if (limit.aborted) problems.push(`it gave no answer within ${TIMEOUT_MS / 1000} s`);
    else problems.push(error instanceof Failure ? error.failure.detail : "it could not be started");
  } finally {
    server.closeAllConnections();
    server.close();
  }
  if (calls === 0) problems.push("it did not call the model");
  else if (problems.length === 0 && (end?.type !== "stop" || text !== expected)) problems.push("its answer was not the one the model gave");
  if (problems.length > 0) throw new Failure("not_isolated", `${client} failed its rehearsal, so nothing was sent: ${[...new Set(problems)].join("; ")}`);
}

interface Known { result: Promise<unknown>; waiting: number; done: boolean; stop: AbortController }
const known = new Map<string, Known>();

/**
 * Callers with the same key share one run of `work`: those who come while it lasts, and with
 * `remember` all later ones too. A failure is not remembered, so that a repaired setup works at
 * once. When nobody waits for it any more, it is stopped.
 */
export async function once<T>(key: string, signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>, { remember = true } = {}): Promise<T> {
  let entry = known.get(key);
  if (!entry) {
    const stop = new AbortController();
    const started: Known = { result: work(stop.signal), waiting: 0, done: false, stop };
    const forget = () => { if (known.get(key) === started) known.delete(key); };
    started.result.then(() => {
      started.done = true;
      if (!remember) forget();
    }, forget);
    known.set(key, entry = started);
  }
  entry.waiting += 1;
  try {
    return await unlessAborted(entry.result as Promise<T>, signal);
  } finally {
    entry.waiting -= 1;
    if (entry.waiting === 0 && !entry.done) {
      if (known.get(key) === entry) known.delete(key);
      entry.stop.abort();
    }
  }
}

async function read(request: IncomingMessage): Promise<Json | undefined> {
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of request) chunks.push(chunk as Buffer); // fails when the client breaks off
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Json;
  } catch {
    return undefined;
  }
}

function stream(response: ServerResponse, events: readonly Json[]): void {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) response.write(`event: ${String(event["type"])}\ndata: ${JSON.stringify(event)}\n\n`);
  response.end();
}
