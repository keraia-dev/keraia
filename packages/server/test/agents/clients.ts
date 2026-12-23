// SPDX-License-Identifier: AGPL-3.0-only

// Somebody who has both vendor clients, and both vendors on this machine. The clients are the installed ones. The logins
// are invented and lie in a home of the test, the vendors' servers are ours (packages/providers/test/support/vendor.ts),
// and in the place of the system's keychain tool stands a script that keeps the login in a file. No keychain is touched.

import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { type Provider, createProvider } from "@keraia/providers";
import { endCodex } from "../../../providers/src/cli/codex-app.ts";
import type { Confinement } from "../../../providers/src/cli/confine.ts";
import { findProgram } from "../../../providers/src/cli/process.ts";
import { systemTime } from "../../../providers/src/time.ts";
import { CODEX_ADDRESS, CODEX_MODEL, codexCall, codexEvents, codexStream, codexText, codexToken, isModelCall as isCodexCall, readCodex } from "../../../providers/test/support/clients.ts";
import { type Answer, json, sse } from "../../../providers/test/support/server.ts";
import { type Hit, hasOpenssl, vendor } from "../../../providers/test/support/vendor.ts";

export const CLAUDE_MODEL = "claude-opus-5-6";
export { CODEX_MODEL };
/** Both know the address of their account. It may be nowhere in what Keraia keeps. */
export const ADDRESSES = ["Walrus.Person@Example.org", CODEX_ADDRESS];
const LATER = 4_102_444_800;

/** What a model says next. It reads the conversation of the request as text, without the prompt, and `nth` counts the requests that it got. */
export type Says = (conversation: string, nth: number) => { text: string } | { call: string; arguments: Record<string, unknown> };

/** Why the installed clients cannot be tried here. */
export const missing = (): string | false => {
  if (process.platform !== "darwin") return "clients can be confined only on macOS";
  if (!hasOpenssl()) return "openssl is not installed";
  for (const program of ["claude", "codex", "node"]) try { findProgram(program, process.env); } catch { return `${program} is not installed`; }
  return false;
};

export interface Both extends AsyncDisposable {
  claude: Provider;
  codex: Provider;
  /** The names of the tools that were offered, in all requests of this client to its vendor. */
  offered(client: "claude" | "codex"): string[];
  /** How often each model was asked. */
  asked(client: "claude" | "codex"): number;
  /** The files with the logins, as they are now. */
  logins(): string[];
}

let ids = 0;
function claudeStream(said: ReturnType<Says>): Answer {
  const isCall = "call" in said;
  const block = isCall ? { type: "tool_use", id: `toolu_${ids += 1}`, name: `mcp__keraia__${said.call}`, input: {} } : { type: "text", text: "" };
  const delta = isCall ? { type: "input_json_delta", partial_json: JSON.stringify(said.arguments) } : { type: "text_delta", text: said.text };
  return sse([
    { type: "message_start", message: { id: `msg_${ids += 1}`, type: "message", role: "assistant", model: CLAUDE_MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1_000, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: block }, { type: "content_block_delta", index: 0, delta }, { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: isCall ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 20 } }, { type: "message_stop" },
  ]);
}

export async function bothClients(says: { claude: Says; codex: Says }): Promise<Both> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "keraia-test-both-")));
  const [home, bin] = [join(root, "home"), join(root, "bin")];
  for (const folder of [join(home, ".claude"), join(home, ".codex"), join(home, "Library/Keychains"), bin]) mkdirSync(folder, { recursive: true });
  copyFileSync(join(import.meta.dirname, "../../../providers/test/support/stand-in-keychain.sh"), join(bin, "security"));
  chmodSync(join(bin, "security"), 0o755);
  symlinkSync(realpathSync(findProgram("claude", process.env)), join(bin, "claude"));

  const [account, organisation] = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
  const claudeLogin = join(home, "Library/Keychains/login.keychain-Claude_Code_credentials");
  const login = { accessToken: "sk-ant-oat01-INVENTED", refreshToken: "sk-ant-ort01-INVENTED", expiresAt: LATER * 1_000, scopes: ["user:inference", "user:profile", "user:sessions:claude_code"], subscriptionType: "max", rateLimitTier: "default_claude_max_20x" };
  writeFileSync(claudeLogin, JSON.stringify({ claudeAiOauth: login }), { mode: 0o600 });
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, oauthAccount: { accountUuid: account, emailAddress: ADDRESSES[0], organizationUuid: organisation, organizationName: "Walrus" } }));
  const codexLogin = join(home, ".codex/auth.json");
  const token = codexToken(LATER);
  writeFileSync(codexLogin, JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { id_token: token, access_token: token, refresh_token: "invented", account_id: "invented" }, last_refresh: new Date().toISOString() }), { mode: 0o600 });

  const calls: Record<"claude" | "codex", string[]> = { claude: [], codex: [] };
  const isClaudeCall = ({ method, path }: Hit) => method === "POST" && /^\/v1\/messages(\?|$)/.test(path);
  const server = await vendor((hit) => {
    if (isClaudeCall(hit)) return claudeStream(says.claude(JSON.stringify((JSON.parse(hit.body) as { messages: unknown }).messages), calls.claude.push(hit.body) - 1));
    if (isCodexCall(hit)) {
      const said = says.codex(JSON.stringify(readCodex(JSON.parse(hit.body)).items), calls.codex.push(hit.body) - 1);
      return codexStream(codexEvents(["call" in said ? codexCall(`call_${ids += 1}`, said.call, said.arguments) : codexText(said.text)]));
    }
    if (hit.path === "/api/oauth/profile") return json(200, {
      account: { uuid: account, email: ADDRESSES[0], full_name: "Walrus Person", display_name: "Walrus", has_claude_max: true, has_claude_pro: false, created_at: "2025-01-01T00:00:00Z" },
      organization: { uuid: organisation, name: "Walrus", organization_type: "claude_max", billing_type: "stripe_subscription", rate_limit_tier: "default_claude_max_20x", has_extra_usage_enabled: false },
    });
    if (hit.path.includes("/accounts/check")) return json(200, { accounts: [{ id: "invented", workspace_backend_origin: "https://chatgpt.com", account_routing_override: "NO_CONSTRAINT" }] });
    return undefined;
  });

  const env = { PATH: [bin, dirname(findProgram("codex", process.env)), dirname(findProgram("node", process.env)), "/usr/bin", "/bin"].join(delimiter), HOME: home, ...server.env };
  const confinement: Confinement = { ...server.confinement, keychain: false };
  const open = (provider: "claude-cli" | "codex-cli", model: string) => createProvider({ provider, model }, { env, time: systemTime, confinement });
  const namesIn: Record<"claude" | "codex", (body: string) => string[]> = {
    claude: (body) => ((JSON.parse(body) as { tools?: { name: string }[] }).tools ?? []).map(({ name }) => name),
    codex: (body) => readCodex(JSON.parse(body)).tools.map(({ name }) => name),
  };
  return {
    claude: open("claude-cli", CLAUDE_MODEL), codex: open("codex-cli", CODEX_MODEL),
    offered: (client) => [...new Set(calls[client].flatMap(namesIn[client]))].sort(),
    asked: (client) => calls[client].length,
    logins: () => [claudeLogin, codexLogin].map((file) => readFileSync(file, "utf8")),
    async [Symbol.asyncDispose]() {
      await endCodex({ HOME: home });
      await server[Symbol.asyncDispose]();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    },
  };
}
