// SPDX-License-Identifier: AGPL-3.0-only

// Literal bytes in, answers out. HTTP clients repair, reorder or refuse what the cases of HTTP are about.

import { type NetConnectOpts, connect, createServer } from "node:net";
import { after } from "node:test";
import { match } from "../../src/http/router.ts";
import { checkAnswer } from "../support/check.ts";
import { within } from "../support/wait.ts";

/** A socket, or a port of this machine with the headers a request on it needs. */
export type Target = string | { readonly port: number; readonly host?: string; readonly good?: Readonly<Record<string, string>> };

export interface WireAnswer {
  readonly status: number;
  readonly headers: Headers;
  readonly body: string;
  /** The code of an error of ours; Bun's own refusals have no body. */
  readonly code: string | undefined;
}

export interface Exchange {
  readonly answers: readonly WireAnswer[];
  /** Whether the server ended the connection. */
  readonly closed: boolean;
}

const optionsOf = (target: Target): NetConnectOpts => (typeof target === "string" ? { path: target } : { host: target.host ?? "127.0.0.1", port: target.port });

/**
 * Sends the bytes, waits for `count` answers and then sends a harmless request: whatever the bytes could still cause has
 * been dealt with when that one is answered. Returns the answers to the bytes, and whether the connection ended before
 * the harmless request had its answer. Bun ends a connection on which a request arrives while another is worked on.
 */
export async function exchange(target: Target, bytes: string | Uint8Array, count = 1): Promise<Exchange> {
  const socket = connect(optionsOf(target));
  const last = requestText("GET", "/v1/capabilities", typeof target === "string" ? {} : target.good);
  let received = Buffer.alloc(0);
  let closed = false;
  let asked = false;
  const answers: WireAnswer[] = [];
  const isLast = () => answers.at(-1)?.body.includes('"operations":[') ?? false;
  await within(new Promise<void>((resolve, reject) => {
    socket.once("connect", () => { socket.write(bytes); });
    socket.on("data", (more) => {
      received = Buffer.concat([received, more as Buffer]);
      for (let answer = cut(); answer; answer = cut()) answers.push(answer);
      if (isLast()) resolve();
      else if (!asked && answers.length >= count) asked = socket.write(last) || true;
    });
    // A refused connection may be reset, which is an end like any other.
    socket.on("error", (error: NodeJS.ErrnoException) => { if (error.code !== "ECONNRESET" && error.code !== "EPIPE") reject(error); });
    socket.on("close", () => {
      closed = true;
      // The answer to a HEAD has a length and no body.
      const headOnly = cut(false);
      if (headOnly) answers.push(headOnly);
      resolve();
    });
  }), () => `neither an answer nor an end: ${JSON.stringify(received.toString("latin1").slice(0, 500))}`);
  socket.destroy();
  const own = isLast() ? answers.slice(0, -1) : answers;
  if (own[0]?.code !== undefined) checkError(bytes, own[0]);
  return { answers: own, closed };

  function cut(whole = true): WireAnswer | undefined {
    const end = received.indexOf("\r\n\r\n");
    if (end === -1) return undefined;
    const [start = "", ...lines] = received.subarray(0, end).toString("latin1").split("\r\n");
    const headers = new Headers(lines.map((line): [string, string] => { const at = line.indexOf(":"); return [line.slice(0, at), line.slice(at + 1).trim()]; }));
    const size = Number(headers.get("content-length") ?? 0);
    if (whole && received.length < end + 4 + size) return undefined;
    const body = received.subarray(end + 4, end + 4 + size).toString("utf8");
    received = received.subarray(end + 4 + size);
    const code = body.startsWith('{"error":') ? (JSON.parse(body) as { error: { code: string } }).error.code : undefined;
    return { status: Number(start.split(" ")[1]), headers, body, code };
  }
}

/** Compares the refusal of the first request with the contract of the operation that its first line names. */
function checkError(bytes: string | Uint8Array, { status, headers, body }: WireAnswer): void {
  const [, method = "", target = ""] = /^([A-Z]+) (\S+) HTTP/.exec(Buffer.from(bytes).toString("latin1")) ?? [];
  // To the server a `#` is a character of the path.
  const matched = match(method, URL.parse(target.replaceAll("#", "%23"), "http://localhost")?.pathname ?? "");
  checkAnswer(matched && "operation" in matched ? matched.operation : undefined, method, status, headers, JSON.parse(body));
}

/** One request as text. A header with `null` is left out. */
export function requestText(method: string, path: string, headers: Readonly<Record<string, string | null>> = {}, body = ""): string {
  const all = { Host: "localhost", "X-Keraia-Client": "wire/0", ...(body !== "" && { "Content-Length": String(Buffer.byteLength(body)) }), ...headers };
  return `${method} ${path} HTTP/1.1\r\n${Object.entries(all).flatMap(([name, value]) => (value === null ? [] : [`${name}: ${value}\r\n`])).join("")}\r\n${body}`;
}

/** A port that nobody has, on either loopback address. */
export async function freePort(): Promise<number> {
  const held = await occupy(0);
  await held.free();
  return held.port;
}

/** Another program that has a port. */
export async function occupy(port: number, host = "127.0.0.1"): Promise<{ port: number; free(): Promise<void> }> {
  const server = createServer((socket) => socket.destroy());
  await within(new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, host, resolve); }), () => `cannot listen on ${host}`);
  const free = () => new Promise<void>((resolve) => { server.close(() => resolve()); });
  after(free);
  return { port: (server.address() as { port: number }).port, free };
}

/** What `ssh -L` and `socat` do: a port whose bytes go to the socket unchanged. */
export async function forward(socket: string): Promise<number> {
  const relay = createServer((outside) => {
    const inside = connect({ path: socket });
    outside.on("error", () => inside.destroy()).pipe(inside);
    inside.on("error", () => outside.destroy()).pipe(outside);
  });
  await new Promise<void>((resolve) => { relay.listen(0, "127.0.0.1", resolve); });
  after(() => { relay.close(); });
  return (relay.address() as { port: number }).port;
}

/** Whether one of our servers answers there. A VPN may accept connections to its own address and never say a word. */
export const answersHere = (target: Target): Promise<boolean> => new Promise((resolve) => {
  const socket = connect({ ...optionsOf(target), timeout: 1_000 } as NetConnectOpts);
  const done = (answer: boolean) => { socket.destroy(); resolve(answer); };
  socket.once("connect", () => { socket.write(requestText("GET", "/v1/health")); });
  socket.once("data", (bytes) => done(bytes.toString("latin1").includes('"requestId"'))).once("error", () => done(false)).once("close", () => done(false)).once("timeout", () => done(false));
});

export const canConnect = (target: Target): Promise<boolean> => within(new Promise((resolve) => {
  const socket = connect({ ...optionsOf(target), timeout: 2_000 } as NetConnectOpts);
  const done = (answer: boolean) => { socket.destroy(); resolve(answer); };
  socket.once("connect", () => done(true)).once("error", () => done(false)).once("timeout", () => done(false));
}), () => "neither connected nor refused");
