// SPDX-License-Identifier: AGPL-3.0-only

// What the tests of SETTINGS share: the real server on a real folder, and a computer whose variables, local servers and
// clients belong to the test. Nothing here asks a vendor, and no test depends on what runs on the machine.

import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { join } from "node:path";
import { after, test as nodeTest } from "node:test";
import { sessionsState, standingOf } from "@keraia/host";
import { type ClientStatus, type FauxScript, SERVICES, available } from "@keraia/providers";
import type { LedgerEvent, Ulid } from "@keraia/schema";
import type { Parts } from "../../src/app.ts";
import { StartError, refuse } from "../../src/codes.ts";
import type { RoleChoices, Settings, SettingsPreview } from "../../src/contract/index.ts";
import { createOutside } from "../../src/outside/index.ts";
import { createSessions } from "../../src/sessions/index.ts";
import { createSettings } from "../../src/settings/index.ts";
import type { World } from "../../src/settings/services.ts";
import { createStart } from "../../src/start/index.ts";
import { hashOfSettings } from "../../src/start/settings.ts";
import type { Answer } from "../support/client.ts";
import { type ScriptedModels, scriptedModels } from "../support/models.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import type { TestSeams } from "../support/seams.ts";
import { type TestServer, startTestServer } from "../support/server.ts";

const opened: TestSeams[] = [];
/** A fault is a mistake of ours wherever it is seen, so no test passes with one. `faults` is how many it makes on purpose. */
export const test = (name: string, run: () => Promise<void> | void, faults = 0): void => {
  void nodeTest(name, { timeout: 60_000 }, async () => {
    opened.length = 0;
    await run();
    const found = opened.flatMap(({ log }) => log.entries.filter(({ level }) => level === "error"));
    assert.equal(found.length, faults, JSON.stringify(found));
  });
};

/** For what an installed client says. Elsewhere none is started, and SETTINGS-12 has a test for that. */
export const testOnMac: typeof test = (name, run, faults) => { if (process.platform === "darwin") test(name, run, faults); else nodeTest(name, { skip: "clients can be confined only on macOS" }, () => {}); };

// ---- a computer

/** What a client of a vendor says when it is asked, by its provider. Absent: it is not installed. `credits`: an answer has said that its vendor goes on with paid credits. */
export type Clients = Partial<Record<"claude-cli" | "codex-cli", ClientStatus & { version?: string; credits?: true }>>;
export interface Computer {
  env?: Record<string, string>;
  /** Addresses of stand-ins, by service. All others are not running. */
  local?: Record<string, string | readonly string[]>;
  clients?: Clients;
  lists?: World["listModels"];
}
export interface TestWorld extends World {
  /** Whom somebody has asked, in order. */
  readonly asked: string[];
  readonly clients: Clients;
  readonly env: Record<string, string>;
  local: Record<string, string | readonly string[]>;
}

export function computer({ env = {}, local = {}, clients = {}, lists }: Computer = {}): TestWorld {
  const asked: string[] = [];
  const heard = new Map<string, ClientStatus["pays"]>();
  const world: TestWorld = {
    asked, clients, env, local,
    available: (options = {}) => available({ ...options, addresses: options.addresses ?? Object.fromEntries(SERVICES.filter(({ kind }) => kind === "local").map(({ id }) => [id, world.local[id] ?? []])) }),
    listModels: async (model, options) => { asked.push(model.service!); return lists ? lists(model, options) : { ok: true, models: [] }; },
    askClient: async (client) => {
      asked.push(client);
      const { state, pays, because, credits } = clients[client]!;
      heard.set(client, pays);
      return { state, pays: credits ? "per_token" : pays, ...(because && { because }) };
    },
    paidWith: (client) => (clients[client]?.credits ? "per_token" : heard.get(client)),
    clientVersion: (client) => (clients[client] ? clients[client].version ?? "1" : undefined),
  };
  return world;
}

/** A server on a loopback address, and what it was asked for. */
export async function standIn(answer: (request: IncomingMessage, response: ServerResponse) => void, host = "127.0.0.1"): Promise<{ url: string; requests: { path: string; headers: IncomingMessage["headers"] }[]; close(): Promise<void> }> {
  const requests: { path: string; headers: IncomingMessage["headers"] }[] = [];
  const server = createServer((request, response) => { requests.push({ path: request.url!, headers: request.headers }); answer(request, response); });
  await new Promise<void>((resolve) => { server.listen(0, host, resolve); });
  const close = () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
  after(close);
  const { port } = server.address() as { port: number };
  return { url: `http://${host.includes(":") ? `[${host}]` : host}:${port}/v1`, requests, close };
}
export const json = (response: ServerResponse, body: unknown): void => { response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body)); };
/** Ollama with these models. The list can be changed while it runs. */
export async function ollama(models: { name: string; remote_host?: string; capabilities?: string[] }[]) {
  return standIn((_request, response) => json(response, { models }));
}

// ---- a project

export interface Room extends TestServer {
  readonly world: TestWorld;
  readonly file: string;
  read(): string;
  write(text: string): void;
  settings(): Promise<Settings>;
  /** By default for the file as it is. */
  preview(roles?: RoleChoices, revision?: string): Promise<Answer<"previewSettings">>;
  shown(roles?: RoleChoices): Promise<SettingsPreview>;
  /** Shows, agrees and applies, as a person does. */
  choose(roles?: RoleChoices): Promise<SettingsPreview>;
  apply(preview: Pick<SettingsPreview, "revision" | "consent">, roles?: RoleChoices, key?: string): Promise<Answer<"applySettings">>;
  events(): LedgerEvent[];
  decisions(): Record<string, unknown>[];
}

export interface RoomOptions {
  root?: string;
  /** The whole of keraia.toml. Whatever it reaches was allowed on this machine. */
  toml?: string;
  world?: TestWorld;
  seams?: TestSeams;
  parts?: Partial<Parts>;
  modules?: Partial<Parts["modules"]>;
  /** Nobody is there who could allow anything. */
  isUnattended?: boolean;
}

const none = () => ({});
export const tomlOf = (root: string): string => join(root, "keraia.toml");
/** Two lines of an entry whose model a script answers for. */
export const FAUX = 'provider = "faux"\ncapabilities = { tools = true }';
/** The lines before any choice, as short as they can be. */
export const PLAIN = `[project]\nname = "test"\nlanguage = "en"\n`;

export async function room({ root = newProject(), toml, world = computer(), seams, parts = {}, modules = {}, isUnattended = false }: RoomOptions = {}): Promise<Room> {
  const file = tomlOf(root);
  if (toml !== undefined) writeFileSync(file, toml);
  const start = (trust?: string) => startTestServer({
    root, ...(seams && { seams }), parts: {
      createStart: (deps) => createStart({ ...deps, ...(trust !== undefined && { consent: { trust: trust as never } }) }),
      modules: { read: none, http: none, sessions: none, sources: none, workspace: none, review: none, audit: none, build: none, release: none, bundle: none, settings: (core) => createSettings(core, world), ...modules },
      ...parts,
    },
  });
  const server = await start().catch((error: unknown) => {
    if (isUnattended || !(error instanceof StartError) || error.code !== "project_not_trusted") throw error;
    return start(hashOfSettings((error.details as { settings: Parameters<typeof hashOfSettings>[0] }).settings));
  });
  const { client } = server;
  opened.push(server.seams);
  const made: Room = {
    ...server, world, file,
    read: () => readFileSync(file, "utf8"),
    write: (text) => { writeFileSync(file, text); },
    settings: async () => (await client.call("getSettings")).ok(),
    async preview(roles, revision) { return client.call("previewSettings", { body: { revision: (revision ?? (await made.settings()).revision!) as never, ...(roles && { roles }) } }); },
    shown: async (roles) => (await made.preview(roles)).ok(),
    async choose(roles) {
      const shown = await made.shown(roles);
      (await made.apply(shown, roles)).ok();
      return shown;
    },
    apply: (preview, roles, key) => client.call("applySettings", { body: { revision: preview.revision, consent: preview.consent!, ...(roles && { roles }) }, ...(key !== undefined && { key }) }),
    events: () => ledgerOf(root),
    decisions: () => ledgerOf(root).flatMap((event) => (event.type === "human.decided" ? [event.data as Record<string, unknown>] : [])),
  };
  return made;
}

/** Files that a write has not finished. */
export const halfWritten = (root: string): string[] => [root, join(root, ".keraia")].flatMap((folder) => readdirSync(folder).filter((name) => name.startsWith(".tmp-")));

// ---- with sessions

export interface Stage extends Room {
  readonly models: ScriptedModels;
  create(body?: Record<string, unknown>): Promise<string>;
  say(session: string, words: string): Promise<void>;
  /** Until the session has this state, by what the ledger says. */
  rests(session: string, state: "idle" | "paused", reason?: string): Promise<void>;
}
/** The room with the real sessions. Each entry of `[models]` that is used has a script here, by its name. */
export async function stage({ models: scripts, prompts = {}, opening = async () => {}, ...options }: RoomOptions & {
  models: Record<string, FauxScript>;
  prompts?: Record<string, string>;
  /** Runs when a session has opened its models and is not recorded yet. */
  opening?: () => Promise<void>;
}): Promise<Stage> {
  const capabilities = { tools: true, structured_output: "json_schema", context_window: 200_000, max_output: 8_000 } as const;
  const scripted = scriptedModels(Object.fromEntries(Object.entries(scripts).map(([name, script]) => [name, { script, options: { model: `${name}-1`, family: `faux/${name}`, capabilities } }])));
  const made = await room({
    ...options, modules: { sessions: createSessions, audit: () => ({ prompts: { checker: "Judge.", ...prompts } }), ...options.modules },
    parts: {
      outside: (around) => {
        const outside = createOutside(around);
        return { ...outside, models: { ...scripted, open: (name) => { if (!Object.hasOwn(scripts, name)) throw refuse("not_configured", { setting: `models.${name}` }); return scripted.open(name); } }, shell: { ...outside.shell, sandbox: async () => { await opening(); return { active: true, kind: "sandbox-exec", version: "1" }; } } };
      },
      ...options.parts,
    },
  });
  const { client, records: { history } } = made;
  return {
    ...made, models: scripted,
    create: async (body = {}) => (await client.call("createSession", { body: { document: "review", autoConfirmPlan: true, ...body } })).ok().session.session,
    async say(session, words) { (await client.call("sendInput", { params: { session } as never, body: { text: words, mode: "queue" } })).ok(); },
    async rests(session, state, reason) {
      const now = () => history.read((all) => standingOf(all.of(sessionsState).sessions.get(session as Ulid)!, -1));
      for (let left = 2_000; left > 0; left -= 1) {
        const standing = now();
        if (standing.state === state && (reason === undefined || (standing.state === "paused" && standing.reason === reason))) return;
        await new Promise((resolve) => { setTimeout(resolve, 5); });
      }
      assert.fail(`${JSON.stringify(now())}: ${made.events().slice(-30).map(({ type }) => type).join(" ")}`);
    },
  };
}

// ---- choices

/** What a variable holds. No answer, log or ledger may have it. */
export const A_KEY = "canary-value-of-a-variable";

export const OPUS = { use: "service", service: "anthropic", model: "claude-opus-5-6" } as const;
export const GEMINI = { use: "service", service: "google", model: "gemini-helium" } as const;
export const CLAUDE = { use: "service", service: "claude-agent", model: "claude-opus-5-6" } as const;
export const CODEX = { use: "service", service: "codex", model: "gpt-6.2-sol" } as const;
export const NOBODY = { use: "none" } as const;
export const ownAt = (address: string, more: { model?: string; keyVariable?: string } = {}) => ({ use: "address", address, provider: "openai-chat", model: "example-model-1", ...more }) as const;

/** Searches everything the server has said, written and kept for words that nobody may see there. */
export function assertAbsent(words: readonly string[], ...places: unknown[]): void {
  const all = places.map((place) => (typeof place === "string" ? place : JSON.stringify(place))).join("\n");
  for (const word of words) assert.ok(!all.includes(word), `${word.slice(0, 6)}… is in ${all.slice(Math.max(0, all.indexOf(word) - 80), all.indexOf(word) + 20)}`);
}
