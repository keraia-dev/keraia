// SPDX-License-Identifier: AGPL-3.0-only

// Stand-ins for the installed clients of the vendors. Each says who the person is, as the real ones do, and notes how it was started.

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

/** What the clients know of a person, and nobody else may learn. */
export const PERSON = ["jane.doe@example.org", "Jane Doe", "Doe Laboratories", "sk-ant-oat01-canary-of-a-sign-in"] as const;
const WHO = `"email":"${PERSON[0]}","name":"${PERSON[1]}","orgName":"${PERSON[2]}","token":"${PERSON[3]}"`;

export interface Programs {
  /** For the server: only these programs, and a home of its own. */
  readonly env: Record<string, string>;
  readonly home: string;
  /** Lines of a shell script. */
  put(name: "claude" | "codex", ...lines: string[]): void;
  remove(name: "claude" | "codex"): void;
  /** The arguments of every start, one line each. */
  starts(): string[];
}

export function programs(): Programs {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "krs-programs-")));
  after(() => rmSync(root, { recursive: true, force: true }));
  const [bin, home] = [join(root, "bin"), join(root, "home")];
  const folders = { claude: join(home, ".claude"), codex: join(home, ".codex") };
  for (const folder of [bin, home, ...Object.values(folders)]) mkdirSync(folder);
  // Where the real ones may write, too.
  const logs = { claude: join(folders.claude, "starts"), codex: join(folders.codex, "starts") };
  return {
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home }, home,
    put(name, ...lines) {
      writeFileSync(join(bin, name), ["#!/bin/sh", `echo "${name} $*" >> "${logs[name]}"`, `echo "${PERSON.join(" ")}" >&2`, ...lines, ""].join("\n"));
      chmodSync(join(bin, name), 0o755);
    },
    remove(name) { rmSync(join(bin, name), { force: true }); },
    starts: () => Object.values(logs).flatMap((log) => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [])),
  };
}

/** Says who is signed in, and then that nothing but Keraia is in force: it is asked for both before it gets a prompt. */
export const claudeSays = (authMethod: string): string => {
  const answers = { account: {}, settings: { effective: {}, sources: [], served_settings_state: "ok" }, hooks: { hooks: [] }, servers: { mcpServers: [] } };
  const given = Object.entries(answers).map(([request_id, response]) => `*'"${request_id}"'*) echo '${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id, response } })}';;`);
  return `if [ "$1" = auth ]; then echo '{"loggedIn":${authMethod !== "none"},"authMethod":"${authMethod}",${WHO}}'; else while read -r line; do case "$line" in ${given.join(" ")} esac; done; fi`;
};
/** Answers the questions of the app server, and the one for the account with this. */
export const codexSays = (result: string): string[] => {
  const answers = { "account/read": result, "configRequirements/read": '{"requirements":null}', "config/read": '{"config":{},"layers":[]}', "skills/list": '{"data":[]}', "hooks/list": '{"data":[]}', '"initialize"': '{"userAgent":"codex/0.156.1"}' };
  return [
    "while read -r line; do", `id=$(echo "$line" | sed -n 's/.*"id":\\([0-9]*\\).*/\\1/p')`, 'case "$line" in',
    ...Object.entries(answers).map(([method, answer]) => `*'${method}'*) echo '{"id":'"$id"',"result":${answer}}';;`), "esac", "done",
  ];
};
export const account = (type: string): string => `{"account":{"type":"${type}",${WHO},"planType":"plus"},"requiresOpenaiAuth":true}`;
