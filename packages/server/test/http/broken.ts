// SPDX-License-Identifier: AGPL-3.0-only

// A server that breaks once at each stage of a request, with a key in the text of every exception. As a program it takes
// the project folder; errors.test.ts sends the requests of `STAGES` in their order.

import type { Routes } from "../../src/ports/index.ts";
import { run } from "../../src/run.ts";
import { systemSeams } from "../../src/seams.ts";
import { fakes } from "./support.ts";

export const CANARY = "sk-canary-4f1d";

export const STAGES: readonly { stage: string; method: string; path: string; status: number }[] = [
  { stage: "admission", method: "GET", path: "/v1/health", status: 500 },
  // Here the answer to the error breaks as well.
  { stage: "failing-twice", method: "GET", path: "/v1/health", status: 500 },
  { stage: "health", method: "GET", path: "/v1/health", status: 500 },
  { stage: "read", method: "GET", path: "/v1/project", status: 500 },
  { stage: "read-later", method: "GET", path: "/v1/documents", status: 500 },
  { stage: "answer", method: "GET", path: "/v1/jobs", status: 500 },
  { stage: "respond", method: "GET", path: `/v1/blobs/sha256:${"0".repeat(64)}`, status: 500 },
  { stage: "no-error", method: "GET", path: "/v1/sessions", status: 500 },
  { stage: "our-code", method: "GET", path: "/v1/claims", status: 500 },
  { stage: "prepare", method: "POST", path: "/v1/glossary", status: 500 },
  { stage: "decide", method: "POST", path: "/v1/glossary", status: 500 },
  { stage: "after-commit", method: "POST", path: "/v1/glossary", status: 500 },
  { stage: "stream", method: "GET", path: "/v1/events?after=start", status: 200 },
];

/** What a failed `fetch` looks like: the address, with the key in it, is in several fields. */
const broken = (): Error => Object.assign(new Error(`cannot reach https://user:${CANARY}@models.example.org`, { cause: new Error(CANARY) }), { path: `https://models.example.org/?key=${CANARY}`, code: "ConnectionRefused" });

const routes = {
  getProject: { read() { throw broken(); } },
  listDocuments: { read: () => ({ later: () => Promise.reject(broken()) }) },
  listJobs: { answer() { throw broken(); } },
  getBlob: { respond: () => Promise.reject(broken()) },
  listSessions: { answer() { throw CANARY; } },
  // Not a refusal of ours, although it looks like one.
  listClaims: { answer() { throw Object.assign(new Error(CANARY), { code: "invalid_request", details: { fields: [{ path: CANARY, problem: CANARY }] } }); } },
  streamEvents: {
    respond() {
      let sent = false;
      return new Response(new ReadableStream({ pull(controller) { if (sent) throw broken(); sent = true; controller.enqueue(new TextEncoder().encode("event: hello\n")); } }), { headers: { "Content-Type": "text/event-stream" } });
    },
  },
} as unknown as Routes;

if (import.meta.main) {
  const seams = systemSeams();
  const steps = ["command.validated", "commit.enter", "respond.before"];
  /** The first thing a request needs is an ID, and so does the answer to an error before that. Which of these four attempts break. */
  let breaks: boolean[] = [];
  const pass = (step: string) => {
    if (step === "start.ready") breaks = [true, false, true, true];
    if (step === steps[0]) { steps.shift(); throw broken(); }
  };
  const random = (size: number) => {
    if (breaks.shift()) throw broken();
    return seams.random(size);
  };
  void run(process.argv.slice(2), {
    version: "0.0.0-test", seams: { ...seams, random, steps: { pass, reach: async (step) => pass(step) } },
    parts: { createHttp: (deps) => fakes(routes).createHttp!({ ...deps, health: () => { throw broken(); } }) },
  });
}
