// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import type { ServiceState, SettingsProblem } from "../../src/contract/index.ts";
import { A_KEY, CLAUDE, GEMINI, PLAIN, type Room, computer, room, test } from "./support.ts";

const writes = (entry: string) => `${PLAIN}[models.gen]\n${entry}\n[roles]\ngenerator = "gen"\n`;
const OLLAMA = writes('service = "ollama"\nprovider = "openai-chat"\nmodel = "example-new:30b"');
const GOOGLE = writes('service = "google"\nprovider = "gemini"\nmodel = "gemini-helium"');
const AGENT = writes('service = "claude-agent"\nprovider = "claude-cli"\nmodel = "claude-opus-5-6"');
const asks = (service: string) => async ({ client }: Room) => { (await client.call("askService", { params: { service }, body: {} })).ok(); };
const failing = (kind: "auth" | "quota" | "timeout" | "transport") => async () => ({ ok: false, failure: { kind, detail: "x", status: 0 } as never }) as const;
const agent = (state: string) => computer({ clients: { "claude-cli": { state: state as "ready", pays: "unknown" } } });
const withKey = (kind: Parameters<typeof failing>[0]) => computer({ env: { GEMINI_API_KEY: A_KEY }, lists: failing(kind) });

/** How a generator gets into each state, and whether only the person can get it out of there. */
const STATES: Record<Exclude<ServiceState, "no_answer"> | "no_answer", { toml: string; world: ReturnType<typeof computer>; before?: (room: Room) => Promise<void>; needed: boolean }> = {
  ready: { toml: GOOGLE, world: computer({ env: { GEMINI_API_KEY: A_KEY } }), needed: false },
  not_checked: { toml: AGENT, world: agent("ready"), needed: false },
  key_missing: { toml: GOOGLE, world: computer(), needed: true },
  key_refused: { toml: GOOGLE, world: withKey("auth"), before: asks("google"), needed: false },
  no_credit: { toml: GOOGLE, world: withKey("quota"), before: asks("google"), needed: false },
  address_missing: { toml: writes('service = "azure"\nprovider = "openai-responses"\nmodel = "gpt-5.4"'), world: computer({ env: { AZURE_OPENAI_API_KEY: A_KEY } }), needed: true },
  not_installed: { toml: AGENT, world: computer(), needed: true },
  does_not_run: { toml: AGENT, world: agent("does_not_run"), before: asks("claude-agent"), needed: true },
  unsupported_version: { toml: AGENT, world: agent("unsupported_version"), before: asks("claude-agent"), needed: true },
  signed_out: { toml: AGENT, world: agent("signed_out"), before: asks("claude-agent"), needed: true },
  not_isolated: { toml: AGENT, world: agent("not_isolated"), before: asks("claude-agent"), needed: true },
  not_running: { toml: OLLAMA, world: computer(), needed: false },
  no_answer: { toml: GOOGLE, world: withKey("timeout"), before: asks("google"), needed: false },
  unreachable: { toml: GOOGLE, world: withKey("transport"), before: asks("google"), needed: false },
};

test("SETTINGS-11 only what the person has to supply brings up the first run; everything else is a problem at the role", async () => {
  for (const [state, { toml, world, before, needed }] of Object.entries(STATES)) {
    const one = await room({ toml, world });
    await before?.(one);
    const { setup } = await one.settings();
    assert.equal(setup.entries[0]!.state, state);
    assert.equal(setup.needed, needed, state);
    const said: Pick<SettingsProblem, "code" | "role" | "entry" | "blocks">[] = setup.problems.filter(({ code }) => code === state).map(({ code, role, entry, blocks }) => ({ code, role: role!, entry: entry!, blocks }));
    assert.deepEqual(said, state === "ready" || state === "not_checked" ? [] : [{ code: state, role: "generator", entry: "gen", blocks: false }], state);
    assert.ok(setup.problems.every(({ message }) => message.length > 20 && !message.includes(A_KEY)));
  }
});

test("SETTINGS-11 whatever is missing, the choice can be applied", async () => {
  const one = await room();
  const { setup } = await one.choose({ generator: CLAUDE, auditor: GEMINI });
  assert.deepEqual(setup.problems.map(({ role, code, blocks, setUp }) => [role, code, blocks, setUp?.command ?? setUp?.keyVariable]), [["generator", "not_installed", false, "claude auth login"], ["auditor", "key_missing", false, "GEMINI_API_KEY"]]);
  assert.equal((await one.settings()).setup.needed, true);
});
