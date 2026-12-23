// SPDX-License-Identifier: AGPL-3.0-only

import { lstatSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { dirname, isAbsolute, join } from "node:path";
import { transportCopy as t } from "./copy.ts";

export function socketPath(project: string): string {
  const file = JSON.parse(readFileSync(join(project, ".keraia", "run", "server.json"), "utf8"));
  const path = file.endpoints?.find((entry: any) => entry.transport === "unix")?.path;
  const stat = typeof path === "string" && isAbsolute(path) && lstatSync(dirname(path));
  if (!stat || !stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o7777) !== 0o700) {
    throw { code: "unsafe_socket", message: t.socket };
  }
  return path;
}

export type Frame = { event: string; id?: string; data: any };
const events = new Set(["hello", "ledger", "behind", "caught_up", "delta", "progress", "status", "heartbeat", "session", "job", "bye"]);

/** One JSON data line per frame. Neither UTF-8 nor line endings align with the reads. */
export function parseStream(emit: (frame: Frame) => void) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "", event = "", data = "", id = "";
  return (bytes: Uint8Array) => {
    pending += decoder.decode(bytes, { stream: true });
    let end;
    while ((end = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, end).replace(/\r$/, "");
      pending = pending.slice(end + 1);
      if (!line) {
        if (events.has(event)) emit({ event, ...(id && { id }), data: JSON.parse(data) });
        event = data = id = "";
      } else if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data = line.slice(5);
      else if (line.startsWith("id:")) id = line.slice(3).trim();
    }
  };
}

type Call = {
  signal: AbortSignal;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  binary?: boolean;
  frame?: (frame: Frame) => void;
  timeout?: number;
};

export type Reply = { body: any; status: number; etag?: string; replayed: boolean };

export function exchange(socket: string, path: string, call: Call): Promise<Reply> {
  // node:http otherwise falls back to TCP for an empty socketPath.
  if (!isAbsolute(socket) || !path.startsWith("/v1/")) return Promise.reject({ code: "unsafe_socket", message: t.socket });
  return new Promise((resolve, reject) => {
    const headers = { Host: "localhost", "X-Keraia-Client": "keraia-tui/0.1.0", ...call.headers };
    const req = request({ socketPath: socket, agent: false, method: call.method ?? "GET", path, headers });
    let timeout = call.timeout ?? (call.frame ? 10_000 : 20_000);
    let timer: ReturnType<typeof setTimeout>;
    let greeted = false;
    const fail = (error: unknown) => { finish(); reject(error); req.destroy(); };
    const abort = () => fail({ code: "cancelled", message: t.offline });
    const finish = () => { clearTimeout(timer); call.signal.removeEventListener("abort", abort); };
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => fail({ code: "timeout", message: t.offline }), timeout);
    };
    const parse = parseStream(frame => {
      if (frame.event === "hello") {
        if (greeted || !(frame.data.heartbeatMs > 0)) throw new Error(t.unreadable);
        greeted = true;
        timeout = 3 * frame.data.heartbeatMs;
      } else if (!greeted) throw new Error(t.unreadable);
      call.frame!(frame);
    });
    req.on("error", fail);
    req.on("response", response => {
      const status = response.statusCode ?? 0;
      const streaming = call.frame && status === 200;
      const content: Buffer[] = [];
      response.on("error", fail);
      response.on("aborted", () => fail({ code: "disconnected", message: t.offline }));
      response.on("data", (chunk: Buffer) => {
        if (!streaming) { content.push(chunk); return; }
        try {
          parse(chunk);
          if (greeted && !call.signal.aborted) arm();
        } catch (error) { fail(error); }
      });
      response.on("end", () => {
        finish();
        const raw = Buffer.concat(content);
        let body;
        if (call.binary && status === 200) body = raw;
        else if (!streaming && status !== 304) {
          try { body = JSON.parse(raw.toString("utf8")); } catch { /* An unreadable error is uncertain except for 413. */ }
          if (status === 413) return reject({ code: "payload_too_large", message: t.tooLarge, applied: "no", ...body?.error, status });
          if (status < 200 || status >= 300 || !body) {
            return reject({ code: "unreadable", message: t.unreadable, ...body?.error, status });
          }
        }
        const etag = response.headers.etag;
        resolve({ body, status, ...(etag && { etag }), replayed: response.headers["idempotency-replayed"] === "true" });
      });
    });
    if (call.signal.aborted) return abort();
    call.signal.addEventListener("abort", abort, { once: true });
    arm();
    req.end(call.body);
  });
}
