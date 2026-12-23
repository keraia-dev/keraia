// SPDX-License-Identifier: AGPL-3.0-only

import { setTimeout as sleep } from "node:timers/promises";
import { findProject, runLauncher, type Offer } from "./launcher.ts";
import { exchange, socketPath, type Frame, type Reply } from "./socket.ts";
import { setTextPolicy } from "./text.ts";
import { transportCopy as t } from "./copy.ts";

const seq = (cursor: string) => Number(cursor.split(".")[0]);
const stops = new Set(["abortTurn", "cancelJob"]);
const approvals = new Set(["confirmPlan", "recordDecisions", "signRelease"]);
const fatal = new Set(["unsafe_socket", "wrong_project", "incompatible", "unsupported", "gap", "stopping", "restart_timeout"]);
const refused = new Set(["ENOENT", "ECONNREFUSED", "timeout"]);
const failure = (code: string, message: string) => ({ code, message });
const delay = (ms: number, signal: AbortSignal) => sleep(ms, undefined, { signal }).catch(() => {});
export const reconnectDelay = (count: number) => Math.random() * Math.min(250 * 2 ** count, 5000);

export function earlier(body: any, current: any): boolean {
  if (!body || !current) return false;
  if (body.cursor && current.cursor) return seq(body.cursor) < seq(current.cursor);
  return body.revision < current.revision;
}

function replay(body: any): any {
  const ids = new Set(["claim", "session", "plan", "input", "release", "job", "document", "branch", "event"]);
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === "cursor" || key === "changed" || (ids.has(key) && typeof value === "string")) result[key] = value;
    else if (ids.has(key) && value && typeof value === "object") result[key] = replay(value);
    else if (key === "results" && Array.isArray(value)) result[key] = value.map(replay);
  }
  return result;
}

export function recovery(bye: string, missed: number, restartUntil: number, now: number) {
  if (bye === "stopping") return "stopped";
  if (restartUntil) return now >= restartUntil ? "timeout" : "wait";
  return missed >= 3 ? "launch" : "wait";
}

/** Only a definitive refusal can clear an earlier unanswered attempt. */
export function uncertain(maybe: boolean, applied?: string) {
  return applied === "not_by_this_attempt" ? maybe : applied !== "no";
}

function retry(error: any, count: number, query: boolean) {
  if (error.status === 429 || error.status === 401 || (query && error.status === 500)) return count === 0;
  return count < 5 && ["starting", "overloaded", "command_in_progress"].includes(error.code);
}

function wait(error: any, signal: AbortSignal) {
  return delay((error.retryAfterMs ?? 250) * (1 + Math.random()), signal);
}

type Notify = (event: string, data: any) => void;
type State = "launching" | "checking" | "loading" | "live" | "behind" | "offline" | "relaunching" | "read-only" | "failed";

export class Connection {
  state: State = "launching";
  project: any;
  status: any;
  capabilities: any;
  cursor = "";
  root: string;
  private socket = "";
  private instance = "";
  private projection = "";
  private notify: Notify;
  private controller = new AbortController();
  private cache = new Map<string, Reply>();
  private reads = new Map<string, Promise<any>>();
  private pending = new Map<string, string>();
  private checking = false;
  private generation = 0;
  private backoff = 0;
  private gaps = 0;
  private lastGap = "";

  constructor(folder: string, notify: Notify) {
    this.root = folder;
    this.notify = notify;
  }

  has(operation: string): boolean {
    return this.capabilities?.operations?.includes(operation) === true;
  }

  can(operation: string): boolean {
    return this.has(operation) && (this.state === "live" ||
      (this.state === "behind" && (operation === "sendInput" || stops.has(operation))) ||
      (this.state === "read-only" && stops.has(operation)));
  }

  private change(state: State) {
    if (this.state === state) return;
    this.state = state;
    this.notify("state", state);
  }

  private invalidate(reason: "instance" | "projection" | "history") {
    this.generation++;
    this.reads.clear();
    this.cache.clear();
    if (reason === "history") {
      this.cursor = "";
      this.project = undefined;
      this.pending.clear();
    }
    this.notify("reset", { reason });
  }

  close() {
    this.controller.abort();
    this.change("offline");
  }

  async start() { await this.launch(); }

  async launch(offer?: Offer) {
    this.controller.abort();
    this.controller = new AbortController();
    const { signal } = this.controller;
    try {
      this.change(this.socket ? "relaunching" : "launching");
      this.root = findProject(this.root);
      await this.boot(signal, offer);
      if (signal.aborted) return;
      await this.discover(signal, true);
      if (!signal.aborted) void this.follow(signal);
    } catch (error) {
      if (!signal.aborted) this.fail(error);
    }
  }

  private fail(error: any) {
    this.change("failed");
    this.notify("launcher", error?.message && !error?.syscall ? error : failure("unreachable", t.offline));
  }

  private async boot(signal: AbortSignal, offer?: Offer) {
    let polling = false;
    const timer = setInterval(async () => {
      if (polling || signal.aborted) return;
      polling = true;
      try {
        const health = await this.health(socketPath(this.root), signal, 250);
        if (!signal.aborted && health.status.progress) this.notify("progress", health.status.progress);
      } catch { /* The previous server may have left a stale path. Wait for the launcher. */ }
      finally { polling = false; }
    }, 250);
    try { await runLauncher(this.root, signal, offer); }
    finally { clearInterval(timer); }
  }

  private async health(socket: string, signal: AbortSignal, timeout: number) {
    const { body } = await exchange(socket, "/v1/health", { signal, timeout });
    if (body.api?.major !== 1) throw failure("incompatible", t.wrongVersion);
    if (body.status.state !== "starting" && body.project?.root !== this.root) throw failure("wrong_project", t.wrongProject);
    return body;
  }

  private async discover(signal: AbortSignal, startup: boolean) {
    if (startup) this.change("checking");
    const socket = socketPath(this.root);
    let health = await this.health(socket, signal, 10_000);
    while (!signal.aborted && health.status.state === "starting") {
      this.notify("progress", health.status.progress);
      await delay(250, signal);
      health = await this.health(socket, signal, 10_000);
    }
    if (signal.aborted) return;
    this.socket = socket;
    if (startup) this.change("loading");
    if (this.project && this.project.project !== health.project.project) this.invalidate("history");
    if (this.instance && health.instance !== this.instance) this.invalidate("instance");
    if (this.projection && health.projection !== this.projection) this.invalidate("projection");
    this.status = health.status;
    this.instance = health.instance;
    this.projection = health.projection;
    this.capabilities = await this.get("/v1/capabilities");
    if (!this.has("streamEvents") || !this.has("getProject")) throw failure("unsupported", t.incomplete);
    setTextPolicy(this.capabilities.text);
    const project = await this.get("/v1/project");
    if (!this.cursor) this.cursor = project.cursor;
  }

  private async follow(signal: AbortSignal) {
    let misses = 0, restartUntil = 0, fresh = true, diverged = false;
    while (!signal.aborted) {
      let bye = "";
      try {
        if (!fresh) await this.discover(signal, false);
        if (signal.aborted) return;
        await exchange(this.socket, "/v1/events?after=" + encodeURIComponent(this.cursor), {
          signal, headers: { Accept: "text/event-stream" },
          frame: frame => {
            if (signal.aborted) return;
            if (frame.event === "bye") bye = frame.data.reason;
            if (frame.event === "hello") { misses = 0; restartUntil = 0; }
            if (frame.event === "caught_up") diverged = false;
            this.apply(frame);
          },
        });
      } catch (error: any) {
        if (signal.aborted) return;
        if (fatal.has(error.code)) return this.fail(error);
        if (error.code === "history_diverged") {
          if (diverged) return this.fail(failure("history_diverged", t.changed));
          diverged = true;
          this.invalidate("history");
        }
        misses = refused.has(error.code) ? misses + 1 : 0;
      }
      if (signal.aborted) return;
      this.change("offline");
      if (bye === "restarting") restartUntil = Date.now() + 30_000;
      const action = recovery(bye, misses, restartUntil, Date.now());
      if (action === "stopped") return this.fail(failure("stopping", t.stopped));
      if (action === "timeout") return this.fail(failure("restart_timeout", t.restart));
      if (action === "launch") { await this.launch(); return; }
      fresh = false;
      const pause = reconnectDelay(this.backoff++);
      await delay(restartUntil ? Math.min(pause, restartUntil - Date.now()) : pause, signal);
      if (!signal.aborted && restartUntil && Date.now() >= restartUntil) return this.fail(failure("restart_timeout", t.restart));
    }
  }

  private apply({ event, id, data }: Frame) {
    if (event === "hello") {
      if (data.project !== this.project.project) throw failure("history_diverged", t.changed);
      if (data.instance !== this.instance || data.projection !== this.projection) throw failure("new_server", t.offline);
      return;
    }
    const last = seq(this.cursor);
    if ((event === "ledger" && (data.seq > last + 1 || !id || seq(id) !== data.seq)) ||
        ((event === "heartbeat" || event === "caught_up") && seq(data.head) > last)) {
      this.gaps = this.lastGap === this.cursor ? this.gaps + 1 : 1;
      this.lastGap = this.cursor;
      if (this.gaps >= 3) throw failure("gap", t.gap);
      throw failure("missing_event", t.offline);
    }
    if (event === "ledger") {
      if (data.seq <= last) return;
      this.cursor = id!;
      this.notify("applied", data.seq);
      if (this.state === "live" || this.state === "read-only") this.notify("ledger", data);
      return;
    }
    if (event === "behind") return this.change("behind");
    if (event === "caught_up") {
      this.backoff = 0;
      this.change(this.status.state === "ready" ? "live" : "read-only");
      this.notify("ready", this.project);
      void this.checkPending();
      return;
    }
    if (event === "status") {
      this.status = data;
      if (this.state !== "behind") this.change(data.state === "ready" ? "live" : "read-only");
    }
    if (["delta", "session", "job", "status", "progress"].includes(event)) this.notify(event, data);
  }

  get(path: string): Promise<any> {
    const current = this.reads.get(path);
    if (current) return current;
    const request = this.query(path).finally(() => {
      if (this.reads.get(path) === request) this.reads.delete(path);
    });
    this.reads.set(path, request);
    return request;
  }

  blob(id: string): Promise<Uint8Array> {
    if (!this.has("getBlob")) return Promise.reject(failure("unavailable", t.unavailable));
    return this.query("/v1/blobs/" + encodeURIComponent(id), true);
  }

  private async query(path: string, binary = false) {
    const { signal } = this.controller;
    const prior = this.cache.get(path);
    const generation = this.generation;
    const headers = prior?.etag ? { "If-None-Match": prior.etag } : {};
    for (let i = 0; ; i++) {
      try {
        const reply = await exchange(this.socket, path, { headers, signal, binary });
        if (generation !== this.generation || signal.aborted) throw failure("cancelled", t.offline);
        if (prior && (reply.status === 304 || earlier(reply.body, prior.body))) return prior.body;
        if (path === "/v1/project") this.project = reply.body;
        if (!binary && (reply.etag || reply.body?.revision != null || reply.body?.cursor)) {
          if (path.includes("/items?")) {
            for (const k of this.cache.keys()) if (k.includes("/items?") && k !== path) this.cache.delete(k);
          }
          this.cache.set(path, reply);
        }
        return reply.body;
      } catch (e: any) {
        if (signal.aborted || generation !== this.generation || !retry(e, i, true)) throw e;
        await wait(e, signal);
      }
    }
  }

  async command(operation: string, path: string, body: any, key: string, method = "POST"): Promise<any> {
    const { signal } = this.controller;
    const generation = this.generation;
    const headers = { "Content-Type": "application/json", "Idempotency-Key": key };
    const serialized = JSON.stringify(body);
    let maybe = false;
    const instance = this.instance;
    for (let i = 0; ; i++) {
      if (!this.can(operation) || signal.aborted || generation !== this.generation) {
        if (maybe) break;
        throw failure("unavailable", t.unavailable);
      }
      try {
        const result = await exchange(this.socket, path, { signal, headers: { ...headers, "X-Keraia-Seen": this.cursor }, body: serialized, method });
        return result.replayed ? replay(result.body) : result.body;
      } catch (e: any) {
        if (e.code === "history_diverged") {
          this.invalidate("history");
          void this.reopen();
        }
        if (e.code === "read_only") this.change("read-only");
        maybe = uncertain(maybe, e.applied);
        if (e.applied === "no") throw e;
        if (approvals.has(operation) || !retry(e, i, false)) {
          if (!maybe) throw e;
          break;
        }
        if (e.code === "overloaded" && i === 1) this.notify("busy", t.busy);
        await wait(e, signal);
      }
    }
    this.pending.set(key, instance);
    setTimeout(() => void this.checkPending(), 0);
    throw { ...failure("unclear", t.unknown), key };
  }

  private async reopen() {
    this.controller.abort();
    this.controller = new AbortController();
    const { signal } = this.controller;
    this.change("loading");
    try {
      await this.discover(signal, false);
      if (!signal.aborted) void this.follow(signal);
    } catch (error) { if (!signal.aborted) this.fail(error); }
  }

  private async checkPending() {
    if (this.checking) return;
    const { signal } = this.controller;
    this.checking = true;
    try {
      while (this.pending.size && !signal.aborted && (this.state === "live" || this.state === "read-only")) {
        for (const [key, instance] of this.pending) {
          if (this.state === "read-only" && instance === this.instance) return;
          const outcome = await this.get("/v1/commands/" + encodeURIComponent(key)).catch(() => undefined);
          if (this.pending.has(key) && ["recorded", "not_recorded"].includes(outcome?.state)) {
            this.pending.delete(key);
            this.notify("settled", { key, state: outcome.state });
          }
        }
        if (this.pending.size) await delay(1000, signal);
      }
    } finally {
      this.checking = false;
      if (signal.aborted && !this.controller.signal.aborted) void this.checkPending();
    }
  }
}
