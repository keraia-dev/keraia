// SPDX-License-Identifier: AGPL-3.0-only

// Asks the installed client of a vendor whether somebody is signed in, and what a call would be paid with. That is a
// contact with the vendor, so only on the word of a person. Only by the ways the vendors document:
//   Claude Code: `claude auth status --json`, field `authMethod` (code.claude.com/docs/en/cli-reference)
//   Codex: `account/read` of `codex app-server`, without `refreshToken` (learn.chatgpt.com/docs/app-server)
//
// The client runs as the person would run it: with their environment as it is and their own home. So every way to sign in
// that it has works here, too. It gets no prompt and is not told to sign in or to renew anything. Its answer names the
// address of the person and their organisation: whatever is not one of the words below stays in this file.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { Failure, ProviderConfigError } from "../failure.ts";
import { parseJson } from "../schema.ts";
import { type Time, systemTime } from "../time.ts";
import { PROVIDERS_VERSION } from "../version.ts";
import type { Confinement } from "./confine.ts";
import { checkConfinement } from "./probe.ts";
import { type Env, findProgram, fingerprint, makeWorkspace, runLines } from "./process.ts";

export type Client = "claude-cli" | "codex-cli";
export interface ClientStatus {
  state: "ready" | "signed_out" | "not_installed" | "does_not_run" | "unsupported_version" | "no_answer";
  /** `plan`: the subscription of the person. `per_token`: a key. */
  pays: "plan" | "per_token" | "unknown";
}
export interface AskClientOptions {
  env?: Env;
  confinement?: Confinement;
  time?: Time;
  /** For everything, the turn of another process included. Then the client is ended, with whatever it has started. */
  waitMs?: number;
}

const PROGRAMS: Readonly<Record<Client, string>> = { "claude-cli": "claude", "codex-cli": "codex" };

/** Another value after every change of the program. `undefined`: it is not installed. Starts nothing. */
export function clientVersion(client: Client, env: Env = process.env): string | undefined {
  try {
    return fingerprint(findProgram(PROGRAMS[client], env));
  } catch {
    return undefined;
  }
}

/** Never rejects for what a client does. */
export async function askClient(client: Client, { env = process.env, confinement = {}, time = systemTime, waitMs = 15_000 }: AskClientOptions = {}): Promise<ClientStatus> {
  const unknown = (state: ClientStatus["state"]): ClientStatus => ({ state, pays: "unknown" });
  let program: string;
  try {
    program = findProgram(PROGRAMS[client], env);
  } catch (error) {
    if (error instanceof ProviderConfigError) return unknown("not_installed");
    throw error;
  }
  const limit = new AbortController();
  const cancel = time.after(waitMs, () => limit.abort());
  try {
    await checkConfinement(env, confinement, limit.signal);
    return await inTurn(client, limit.signal, () => QUESTIONS[client]({ client, program, env, confinement, time, signal: limit.signal }));
  } catch {
    // The reason may quote the client, so nobody hears it.
    return unknown(limit.signal.aborted ? "no_answer" : "does_not_run");
  } finally {
    cancel();
  }
}

const turns = new Map<Client, Promise<unknown>>();
/**
 * One process per sign-in at a time: two that find it expired renew it twice with the same token, and a vendor may take
 * that for a theft and sign the person out (docs/agents/sdk-facts.md, 6). Whoever starts such a client goes through here.
 */
export async function inTurn<T>(client: Client, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  const before = turns.get(client);
  const { promise: over, resolve: end } = Promise.withResolvers<void>();
  const mine = Promise.allSettled([before, over]);
  turns.set(client, mine);
  try {
    if (before) await Promise.race([before, aborted(signal)]);
    if (signal.aborted) throw new Failure("aborted", "cancelled");
    return await work();
  } finally {
    end();
    if (turns.get(client) === mine) turns.delete(client);
  }
}
const aborted = (signal: AbortSignal): Promise<void> => new Promise((resolve) => {
  if (signal.aborted) resolve();
  else signal.addEventListener("abort", () => resolve(), { once: true });
});

interface Question { client: Client; program: string; env: Env; confinement: Confinement; time: Time; signal: AbortSignal }

/** So long a client may take to end by itself once it has answered. */
const LEAVING_MS = 2_000;

/**
 * What a client writes when the person starts it, and nothing else in the home. This question alone is enough to make both
 * clients renew a sign-in that has expired (tried with invented ones), and one that cannot store the new one has signed the
 * person out.
 */
const OWN: Readonly<Record<Client, (env: Env, home: string) => { write: string[]; begin: string[] }>> = {
  "claude-cli": ({ CLAUDE_CONFIG_DIR: folder }, home) => ({ write: [folder ?? join(home, ".claude")], begin: [...(folder === undefined ? [join(home, ".claude.json")] : []), ...keychain(home)] }),
  "codex-cli"({ CODEX_HOME }, home) {
    const folder = CODEX_HOME ?? join(home, ".codex");
    return { write: [folder], begin: usesKeychain(folder) ? keychain(home) : [] };
  },
};
/**
 * The keychain of the login, and the lock that the system puts beside it. Reading an entry needs none of this, but whoever
 * stores one writes the file itself: without it `security` ends with "Operation not permitted", and with these two names
 * it works. The other keychains stay closed.
 */
const keychain = (home: string): string[] => ["login.keychain", ".fl"].map((name) => join(home, "Library/Keychains", name));
/** Claude Code keeps its sign-in there unless it cannot. Codex does so if the person has said it (learn.chatgpt.com/docs/auth). */
function usesKeychain(folder: string): boolean {
  try {
    return /^\s*cli_auth_credentials_store\s*=\s*["'](keyring|auto)["']/m.test(readFileSync(join(folder, "config.toml"), "utf8"));
  } catch {
    return false;
  }
}

/** Hands every line of the client to `hear`, until it ends. Once `hear` has heard enough, the client is asked to end. */
async function converse({ client, program, env, confinement, time, signal }: Question, args: readonly string[], ask: (stdin: Writable) => void, hear: (line: string) => boolean): Promise<void> {
  const space = makeWorkspace();
  const home = env["HOME"] ?? homedir();
  const late = new AbortController();
  let [stdin, cancel, isEnough]: [Writable | undefined, () => void, boolean] = [undefined, () => {}, false];
  try {
    const own = Object.fromEntries(Object.entries({ ...env, HOME: home }).filter((entry): entry is [string, string] => entry[1] !== undefined));
    const { write, begin } = OWN[client](env, home);
    for await (const line of runLines({ program, args, env: own, cwd: space.work, confinement, reach: { write: [space.root, ...write], begin, ports: [] }, read: "stdout", input: (given) => ask(stdin = given) }, AbortSignal.any([signal, late.signal]))) {
      if (isEnough || !hear(line)) continue;
      isEnough = true;
      stdin!.end();
      cancel = time.after(LEAVING_MS, () => late.abort());
    }
    if (!isEnough && signal.aborted) throw new Failure("aborted", "cancelled");
  } catch (error) {
    if (!isEnough) throw error;
  } finally {
    cancel();
    space.dispose();
  }
}

const QUESTIONS: Readonly<Record<Client, (question: Question) => Promise<ClientStatus>>> = {
  async "claude-cli"(question) {
    const lines: string[] = [];
    await converse(question, ["auth", "status", "--json"], (stdin) => stdin.end(), (line) => { lines.push(line); return false; });
    const answer = parseJson(lines.join("\n"));
    if (!answer.ok) return { state: "does_not_run", pays: "unknown" };
    const { authMethod } = (answer.value ?? {}) as { authMethod?: unknown };
    switch (authMethod) {
      case "none": return { state: "signed_out", pays: "unknown" };
      case "claude.ai": case "oauth_token": return { state: "ready", pays: "plan" };
      case "api_key": case "api_key_helper": return { state: "ready", pays: "per_token" };
      // `third_party` is a cloud with a bill of its own, and later versions may have further words.
      default: return typeof authMethod === "string" ? { state: "ready", pays: "unknown" } : { state: "unsupported_version", pays: "unknown" };
    }
  },

  async "codex-cli"(question) {
    const { env } = question;
    // The same place as the driver uses (codex-cli.ts): the person may have signed in for Keraia in a folder of its own.
    const own = env["KERAIA_CODEX_HOME"];
    const say = (stdin: Writable, ...messages: object[]) => stdin.write(messages.map((message) => `${JSON.stringify(message)}\n`).join(""));
    let status: ClientStatus = { state: "does_not_run", pays: "unknown" };
    await converse({ ...question, env: own === undefined ? env : { ...env, CODEX_HOME: own } }, ["app-server"], (stdin) => {
      say(stdin, { id: 1, method: "initialize", params: { clientInfo: { name: "keraia", title: null, version: PROVIDERS_VERSION }, capabilities: null } }, { method: "initialized" }, { id: 2, method: "account/read", params: { refreshToken: false } });
    }, (line) => {
      const message = parseJson(line);
      const { id, result } = ((message.ok && message.value) || {}) as { id?: unknown; result?: { account?: { type?: unknown } | null; requiresOpenaiAuth?: unknown } };
      if (id !== 2) return false;
      status = statusOf(result);
      return true;
    });
    return status;
  },
};

function statusOf(result: { account?: { type?: unknown } | null; requiresOpenaiAuth?: unknown } | undefined): ClientStatus {
  // An error instead of a result: this version does not know the question.
  if (result?.account === undefined) return { state: "unsupported_version", pays: "unknown" };
  // Another provider in the settings of the client needs no account.
  if (result.account === null) return { state: result.requiresOpenaiAuth === false ? "ready" : "signed_out", pays: "unknown" };
  const { type } = result.account;
  return { state: "ready", pays: type === "chatgpt" ? "plan" : type === "apiKey" ? "per_token" : "unknown" };
}
