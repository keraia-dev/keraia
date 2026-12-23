// SPDX-License-Identifier: AGPL-3.0-only

// Asks the installed client of a vendor whether somebody is signed in, and what a call would be paid with. That is a
// contact with the vendor, so only on the word of a person. Only by the ways the vendors document:
//   Claude Code: `claude auth status --json`, field `authMethod` (code.claude.com/docs/en/cli-reference)
//   Codex: `account/read` of `codex app-server`, without `refreshToken` (learn.chatgpt.com/docs/app-server)
//
// The client runs with the home of the person and the settings folder in it, where their sign-in is, and with the same list
// of variables as the drivers. No key and no token is on that list: what it says here is what holds for a call. It gets no
// prompt and is not told to sign in or to renew anything. Its answer names the address of the person and their
// organisation: whatever is not one of the words below stays in this file.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Failure, ProviderConfigError } from "../failure.ts";
import { parseJson } from "../schema.ts";
import { type Time, systemTime } from "../time.ts";
import { isolationOfClaude } from "./claude-agent.ts";
import { lookAtCodex } from "./codex-app.ts";
import type { Confinement, Reach } from "./confine.ts";
import { checkConfinement } from "./probe.ts";
import { type Env, baseEnv, findProgram, fingerprint, makeWorkspace, runLines } from "./process.ts";

export type Client = "claude-cli" | "codex-cli";
export interface ClientStatus {
  state: "ready" | "signed_out" | "not_installed" | "does_not_run" | "unsupported_version" | "no_answer" | "not_isolated";
  /** `plan`: the subscription of the person. `per_token`: a key, and also a plan while the vendor goes on with paid credits. */
  pays: "plan" | "per_token" | "unknown";
  /** For `not_isolated`: why the client gets no prompt. */
  because?: "organisation_settings" | "global_instructions" | "client_adds_text" | "no_sandbox";
}
export interface AskClientOptions {
  env?: Env;
  confinement?: Confinement;
  time?: Time;
  /** For everything, the turn of another process included. Then the client is ended, with whatever it has started. */
  waitMs?: number;
}

/** Why no prompt may go to this client, or nothing. Sends nothing to a model. `askClient` asks this when somebody is signed in, and has taken the turn for it. */
export type Isolation = (options: Required<Pick<AskClientOptions, "env" | "confinement" | "time">>, signal: AbortSignal) => Promise<ClientStatus["because"]>;

/** What each client has said last, and whether its vendor has gone on with paid credits since. */
const paid = new Map<Client, { pays: ClientStatus["pays"]; credits: boolean }>();
/** What a client has said last about who pays: when asked, at a start or with an answer. For the gate before a call. */
export function paidWith(client: Client): ClientStatus["pays"] | undefined {
  const last = paid.get(client);
  return last?.credits ? "per_token" : last?.pays;
}
/** For the drivers. `credits` holds until an answer says something else. */
export function notePaid(client: Client, pays: ClientStatus["pays"] | "credits"): void {
  paid.set(client, pays === "credits" ? { pays: paid.get(client)?.pays ?? "unknown", credits: true } : { pays, credits: false });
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
    try {
      await checkConfinement(env, confinement, limit.signal);
    } catch (error) {
      // Without a sandbox no client is started, not even for this question.
      if (error instanceof Failure && error.failure.kind === "not_isolated") return { state: "not_isolated", pays: "unknown", because: "no_sandbox" };
      throw error;
    }
    const status = await QUESTIONS[client]({ program, env, confinement, time, signal: limit.signal });
    if (status.state !== "ready" && status.state !== "not_isolated") return status;
    // That the vendor goes on with paid credits only an answer can say, and only an answer can say that it is over.
    if (status.pays !== "plan" || paidWith(client) !== "per_token" || !paid.get(client)!.credits) notePaid(client, status.pays);
    return { ...status, pays: paidWith(client)! };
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

interface Question { program: string; env: Env; confinement: Confinement; time: Time; signal: AbortSignal }

/** So long a client may take to end by itself once it has answered. */
const LEAVING_MS = 2_000;

/**
 * What a client writes when the person starts it, and nothing else in the home. This question alone is enough to make both
 * clients renew a sign-in that has expired (tried with invented ones), and one that cannot store the new one has signed the
 * person out.
 */
export function placesOf(client: Client, env: Env): Required<Pick<Reach, "write" | "begin">> {
  return OWN[client](env, env["HOME"] ?? homedir());
}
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

/** What the client writes on its standard output until it ends. */
async function outputOf({ program, env, confinement, time, signal }: Question, args: readonly string[]): Promise<string> {
  const space = makeWorkspace();
  const late = new AbortController();
  let cancel = () => {};
  const lines: string[] = [];
  try {
    const home = env["HOME"] ?? homedir();
    const folder = env["CLAUDE_CONFIG_DIR"];
    const own = { ...baseEnv(env, home, { network: true }), TMPDIR: join(space.home, "tmp"), ...(folder !== undefined && { CLAUDE_CONFIG_DIR: folder }), DISABLE_TELEMETRY: "1", DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
    const { write, begin } = placesOf("claude-cli", env);
    for await (const line of runLines({ program, args, env: own, cwd: space.work, confinement, reach: { write: [space.root, ...write], begin, ports: [] }, read: "stdout", input: (stdin) => stdin.end() }, AbortSignal.any([signal, late.signal]))) {
      lines.push(line);
      // One that has answered may still be saving what it has renewed.
      if (parseJson(lines.join("\n")).ok) cancel = time.after(LEAVING_MS, () => late.abort());
    }
    if (signal.aborted) throw new Failure("aborted", "cancelled");
  } catch (error) {
    if (!late.signal.aborted) throw error;
  } finally {
    cancel();
    space.dispose();
  }
  return lines.join("\n");
}

/** Whether somebody is signed in, and then whether anything keeps us from using the client. */
const QUESTIONS: Readonly<Record<Client, (question: Question) => Promise<ClientStatus>>> = {
  async "claude-cli"(question) {
    const answer = parseJson(await inTurn("claude-cli", question.signal, () => outputOf(question, ["auth", "status", "--json"])));
    const status = claudeSays(answer.ok ? answer.value : undefined);
    return status.state === "ready" ? closed(status, await inTurn("claude-cli", question.signal, () => isolationOfClaude(question, question.signal))) : status;
  },
  async "codex-cli"(question) {
    const { account, because } = await lookAtCodex(question, question.signal);
    return closed(codexSays(account), because);
  },
};
const closed = (status: ClientStatus, because: ClientStatus["because"]): ClientStatus => (status.state === "ready" && because ? { state: "not_isolated", pays: status.pays, because } : status);

function claudeSays(answer: unknown): ClientStatus {
  if (answer === undefined) return { state: "does_not_run", pays: "unknown" };
  const { authMethod } = (answer ?? {}) as { authMethod?: unknown };
  switch (authMethod) {
    case "none": return { state: "signed_out", pays: "unknown" };
    case "claude.ai": case "oauth_token": return { state: "ready", pays: "plan" };
    case "api_key": case "api_key_helper": return { state: "ready", pays: "per_token" };
    // `third_party` is a cloud with a bill of its own, and later versions may have further words.
    default: return typeof authMethod === "string" ? { state: "ready", pays: "unknown" } : { state: "unsupported_version", pays: "unknown" };
  }
}

function codexSays(result: { account?: unknown; requiresOpenaiAuth?: unknown } | undefined): ClientStatus {
  // An error instead of a result: this version does not know the question.
  if (result?.account === undefined) return { state: "unsupported_version", pays: "unknown" };
  // Another provider in the settings of the client needs no account.
  if (result.account === null) return { state: result.requiresOpenaiAuth === false ? "ready" : "signed_out", pays: "unknown" };
  const { type } = result.account as { type?: unknown };
  return { state: "ready", pays: type === "chatgpt" ? "plan" : type === "apiKey" ? "per_token" : "unknown" };
}
