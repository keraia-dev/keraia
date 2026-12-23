// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { ended, scene, scriptedTools, test } from "./support.ts";

const OWN = ["propose_plan", "write_section", "revise", "submit", "escalate"];

for (const sandbox of [true, false]) {
  test(`WORK-08 what the server says it can do is what a new session gets, ${sandbox ? "with" : "without"} a sandbox`, async () => {
    const run = await scene({ sandbox, isWhole: true, tools: scriptedTools(), settings: (config) => ({ ...config, tools: { ...config.tools, web_search: true }, web: { ...config.web, search: sandbox ? "searxng" : "none" } }) });
    const capabilities = (await run.client.call("getCapabilities")).ok();
    const project = (await run.client.call("getProject")).ok();
    await run.create();
    const { tools, sandbox: bound } = run.of("session.started").at(-1)!.data;
    assert.deepEqual(capabilities.tools, tools.names);
    assert.deepEqual(capabilities.sandbox, bound);
    assert.deepEqual([capabilities.tools.includes("shell"), capabilities.tools.includes("web_search"), capabilities.webSearch], sandbox ? [true, true, "searxng"] : [false, false, "none"]);
    assert.ok(OWN.every((name) => capabilities.tools.includes(name)), capabilities.tools.join());
    // It is read from a state and looks at nothing, so it knows of the sandbox what health knows.
    assert.deepEqual([project.tools.filter((name) => name !== "shell"), project.webSearch], [tools.names.filter((name) => name !== "shell"), capabilities.webSearch]);
    await ended(run);
  });
}
