// SPDX-License-Identifier: AGPL-3.0-only

// Architecture rules of plan section 3 and spec 5.1, checked on the syntax tree of every source file.
// Runs on Node (`bun run lint:arch`): the TypeScript API does not start under Bun.

import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { after, describe, test } from "node:test";
import { type Node, SyntaxKind } from "typescript/ast";
import { API } from "typescript/sync";

const ROOT = join(import.meta.dirname, "..");
/** Decision of the owner, docs/decisions/2026-12-23-kernel-and-audit.md. */
const KERNEL_LINE_BUDGET = 10_500;

/** Which workspace packages and which npm packages each package may use. */
const LAYERS: Record<string, { internal: string[]; external: string[] }> = {
  schema: { internal: [], external: ["@sinclair/typebox"] },
  kernel: { internal: ["schema"], external: [] },
  audit: { internal: ["kernel", "schema"], external: [] },
  workers: { internal: ["kernel", "schema"], external: [] },
  sources: { internal: ["kernel", "workers", "schema"], external: [] },
  providers: { internal: ["schema"], external: ["@anthropic-ai/claude-agent-sdk", "@anthropic-ai/sdk", "openai"] },
  host: { internal: ["kernel", "sources", "providers", "schema"], external: [] },
  server: { internal: ["host", "audit", "kernel", "sources", "workers", "providers", "schema"], external: [] },
  tui: { internal: [], external: ["ink", "react", "string-width"] },
  cli: { internal: ["schema", "kernel", "audit", "workers", "sources", "providers", "host", "server", "tui"], external: [] },
};

const mayUseNetwork = (path: string) => path.startsWith("packages/kernel/src/net/") || path.startsWith("packages/providers/src/");
/** The client of the server speaks to its socket. */
const mayFetch = (path: string) => mayUseNetwork(path) || path.startsWith("packages/server/src/client/");
/** The launchers in cli and tui start the server. */
const mayStartProcesses = (path: string) => path === "packages/tui/src/launcher.ts" || /^packages\/(workers\/src|cli\/src\/serve)\//.test(path) || /^packages\/providers\/src\/.*cli/.test(path);
/** The trusted base and its schemas run on plain Node as well. */
const isPortable = (path: string) => /^packages\/(kernel|audit|schema)\//.test(path);

const NETWORK_MODULES = /^node:(http|https|http2|net|tls|dns|dns\/promises|dgram)$/;
const PROCESS_MODULES = /^node:child_process$/;
/** Ways around the other rules: loading modules by name, running strings as code, other threads. */
const FORBIDDEN_MODULES = /^(node:(module|vm|worker_threads|cluster|inspector|inspector\/promises|repl|wasi)|bun)$/;
const NETWORK_GLOBALS = new Set(["fetch", "WebSocket", "EventSource", "XMLHttpRequest"]);
const FORBIDDEN_GLOBALS = new Set(["globalThis", "global", "eval", "Function", "require", "Deno"]);
const FORBIDDEN_MEMBERS = new Set(["getBuiltinModule", "binding", "dlopen", "createRequire"]);
const BUN_PROCESS = new Set(["spawn", "spawnSync", "$"]);
const BUN_HARMLESS = new Set(["TOML", "version", "argv", "main"]);
/** Members of Bun that only some files may use. */
const BUN_RESTRICTED: Readonly<Record<string, RegExp>> = {
  // One listener, so one place decides who can connect.
  serve: /^packages\/server\/src\/http\/listener\.ts$/,
  // Reads ranges of stored bytes without loading them.
  file: /^packages\/server\/src\/(http|writer)\//,
};
/**
 * Rules between the modules of the server and of host (packages/server/ARCHITECTURE.md). `object.member` may occur only
 * in these files of the two packages; `*` stands for any object.
 */
const SERVICES = /^packages\/(server|host|cli)\/src\//;
const RESERVED_ACCESS: readonly { object: string; member: string; allowed: RegExp; why: string }[] = [
  { object: "Ledger", member: "*", allowed: /^packages\/(server\/src\/writer|cli\/src)\//, why: "only WRITER opens a ledger" },
  { object: "*", member: "commit", allowed: /^packages\/server\/src\/commands\//, why: "only CMD commits; use a CommandHandler or the journal" },
  { object: "*", member: "enqueue", allowed: /^packages\/(server\/src\/(stream\/follower|http\/answers)|providers\/src\/http)\.ts$/, why: "only a connection of STREAM writes frames; HTTP passes its bytes on" },
  { object: "HumanContext", member: "*", allowed: /^packages\/(server\/src\/http|cli\/src)\//, why: "only a request of a person makes a HumanContext" },
  { object: "*", member: "changeover", allowed: /^packages\/server\/src\/settings\//, why: "only SETTINGS replaces the settings in force" },
  { object: "changeover", member: "*", allowed: /^packages\/server\/src\/settings\//, why: "only SETTINGS replaces the settings in force" },
  { object: "Date", member: "now", allowed: /^packages\/(server\/src\/(seams\.ts|client\/)|cli\/src\/)/, why: "use the Clock" },
  { object: "performance", member: "*", allowed: /^packages\/(server\/src\/(seams\.ts|client\/)|cli\/src\/)/, why: "use the Clock" },
  { object: "Math", member: "random", allowed: /^packages\/(server\/src\/client|cli\/src)\//, why: "use the random source of the ports" },
];
/** Globals that a test could not control. */
const TIMERS = new Set(["setTimeout", "setInterval", "setImmediate"]);
const mayUseTimers = (path: string) => /^packages\/(server\/src\/(seams\.ts|client\/)|cli\/src\/)/.test(path);
/** What every module folder of the server may import besides its own files. */
const SERVER_COMMON = /^packages\/server\/src\/(ports|contract)\/|^packages\/server\/src\/(codes|fault|limits|seams|text)\.ts$/;
/** app.ts puts the modules together, seams.ts names the real sync, run.ts and main.ts start app.ts. */
const SERVER_ROOT = /^packages\/server\/src\/(app|run|main|seams)\.ts$/;

function moduleImport(path: string, target: string): string | undefined {
  const folder = /^packages\/(server|host)\/src\/[^/]+\//.exec(path)?.[0];
  if (path.startsWith("packages/server/src/")) {
    if (SERVER_ROOT.test(path) || SERVER_COMMON.test(target) || (folder && target.startsWith(folder))) return undefined;
    return "a module of the server imports only its own files, ports, contract, codes, fault, limits, seams and text";
  }
  // What the generator is told is decided in one place, and never by code that knows verdicts.
  if ((folder === "packages/host/src/loop/" || folder === "packages/host/src/agents/") && /^packages\/host\/src\/(verify|queue|release)\//.test(target)) return "what writes and answers must not know what checks and people said";
  return undefined;
}

/** Nodes whose first identifier only names a member. */
const MEMBER_NAMES = new Set([SyntaxKind.PropertyAssignment, SyntaxKind.MethodDeclaration, SyntaxKind.MethodSignature, SyntaxKind.PropertySignature, SyntaxKind.PropertyDeclaration, SyntaxKind.GetAccessor, SyntaxKind.ImportSpecifier, SyntaxKind.ExportSpecifier]);

const typescript = new API({ cwd: ROOT });
after(() => typescript.close());

export function violations(path: string, text: string): string[] {
  const found: string[] = [];
  const packageName = path.split("/")[1]!;
  const layer = LAYERS[packageName];
  if (!layer) return [`unknown package ${packageName}: add it to LAYERS`];

  const checkImport = (specifier: string) => {
    if (specifier.startsWith(".")) {
      const target = join(dirname(path), specifier);
      if (!target.startsWith(`packages/${packageName}/`)) found.push(`relative import leaves the package: ${specifier}`);
      const problem = moduleImport(path, target);
      if (problem) found.push(`${problem}: ${specifier}`);
      if (path.startsWith("packages/kernel/src/core/") && !target.startsWith("packages/kernel/src/core/") && target !== "packages/kernel/src/version.ts") found.push(`core must not depend on ${specifier}`);
    } else if (specifier.startsWith("@keraia/")) {
      const target = specifier.split("/")[1]!;
      if (!layer.internal.includes(target)) found.push(`${packageName} must not import ${specifier}`);
    } else if (specifier.startsWith("bun:")) {
      if (isPortable(path) || packageName === "providers" || packageName === "tui") found.push(`${specifier} is not available here`);
    } else if (FORBIDDEN_MODULES.test(specifier)) found.push(`forbidden module ${specifier}`);
    else if (NETWORK_MODULES.test(specifier)) {
      if (!mayUseNetwork(path) && !(path === "packages/tui/src/socket.ts" && specifier === "node:http")) found.push(`network module ${specifier}`);
    } else if (PROCESS_MODULES.test(specifier)) {
      if (!mayStartProcesses(path)) found.push(`process module ${specifier}`);
    } else if (!specifier.startsWith("node:") && !layer.external.some((name) => specifier === name || specifier.startsWith(`${name}/`))) found.push(`dependency ${specifier} is not allowed in ${packageName}`);
  };

  const textOf = (node: Node | undefined) => (node as { text?: string } | undefined)?.text ?? "";
  const walk = (node: Node, parent: Node | undefined, position: number) => {
    const children: Node[] = [];
    node.forEachChild((child) => { children.push(child); });
    switch (node.kind) {
      case SyntaxKind.ImportDeclaration:
      case SyntaxKind.ExportDeclaration:
      case SyntaxKind.ImportType: {
        const stack = [...children];
        for (let child = stack.shift(); child; child = stack.shift()) {
          if (child.kind === SyntaxKind.StringLiteral) { checkImport(textOf(child)); break; }
          if (child.kind === SyntaxKind.LiteralType) child.forEachChild((inner) => { stack.push(inner); });
        }
        break;
      }
      case SyntaxKind.CallExpression:
        if (children[0]?.kind === SyntaxKind.ImportKeyword) {
          if (children[1]?.kind === SyntaxKind.StringLiteral) checkImport(textOf(children[1]));
          else found.push("import() of a computed name");
        }
        break;
      case SyntaxKind.PropertyAccessExpression: {
        const [object, member] = [textOf(children[0]), textOf(children.at(-1))];
        if (FORBIDDEN_MEMBERS.has(member)) found.push(`forbidden member .${member}`);
        if (children[0]?.kind === SyntaxKind.Identifier && object === "Bun") {
          if (isPortable(path)) found.push(`Bun.${member} in portable code`);
          else if (BUN_PROCESS.has(member)) { if (!mayStartProcesses(path)) found.push(`Bun.${member}`); }
          else if (BUN_RESTRICTED[member]?.test(path)) break;
          else if (!BUN_HARMLESS.has(member)) found.push(`Bun.${member} is not on the list of harmless members`);
        }
        if (SERVICES.test(path)) {
          for (const { object: owner, member: name, allowed, why } of RESERVED_ACCESS) {
            if ((owner === "*" || owner === object) && (name === "*" || name === member) && !allowed.test(path)) found.push(`${object || "…"}.${member}: ${why}`);
          }
        }
        break;
      }
      case SyntaxKind.Identifier: {
        const name = textOf(node);
        const isMember = parent !== undefined && ((parent.kind === SyntaxKind.PropertyAccessExpression && position > 0) || (MEMBER_NAMES.has(parent.kind) && position === 0));
        if (isMember) break;
        if (NETWORK_GLOBALS.has(name) && !(name === "fetch" ? mayFetch(path) : mayUseNetwork(path))) found.push(`global ${name}`);
        if (TIMERS.has(name) && SERVICES.test(path) && !mayUseTimers(path)) found.push(`global ${name}: use the Clock`);
        if (name === "Worker" && parent?.kind === SyntaxKind.NewExpression && !path.startsWith("packages/server/src/")) found.push("global Worker");
        if (FORBIDDEN_GLOBALS.has(name)) found.push(`forbidden global ${name}`);
        if (name === "Bun" && parent?.kind !== SyntaxKind.PropertyAccessExpression) found.push("Bun used other than as Bun.member");
        break;
      }
    }
    for (const [index, child] of children.entries()) walk(child, node, index);
  };
  const { sourceFile, dispose } = open(path, text);
  try {
    walk(sourceFile, undefined, 0);
  } finally {
    dispose();
  }
  return found;
}

function open(path: string, text: string) {
  const retained = typescript.createSourceFile(path, text);
  return { sourceFile: retained.sourceFile as Node, dispose: () => retained[Symbol.dispose]() };
}

const files = (pattern: string) => globSync(pattern, { cwd: ROOT, exclude: (path) => path.includes("node_modules") }).map((path) => relative(".", path)).sort();
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const manifest = (path: string) => JSON.parse(read(path)) as { name: string; license: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

describe("the rules catch what they are for", () => {
  const cases: [path: string, code: string, caught: boolean][] = [
    ["packages/kernel/src/core/x.ts", 'import { readFileSync } from "node:fs";', false],
    ["packages/kernel/src/core/x.ts", 'import type { Ulid } from "@keraia/schema";', false],
    ["packages/kernel/src/core/x.ts", 'import { request } from "node:https";', true],
    ["packages/kernel/src/net/x.ts", 'import { request } from "node:https";', false],
    ["packages/kernel/src/net/x.ts", 'import { spawn } from "node:child_process";', true],
    ["packages/kernel/src/core/x.ts", 'import { createNet } from "../net/index.ts";', true],
    ["packages/kernel/src/project/x.ts", 'import { classifyAddress } from "../net/index.ts";', false],
    ["packages/kernel/src/core/x.ts", 'import "bun:sqlite";', true],
    ["packages/sources/src/x.ts", 'import { Database } from "bun:sqlite";', false],
    ["packages/kernel/src/core/x.ts", 'import { Type } from "@sinclair/typebox";', true],
    ["packages/kernel/src/core/x.ts", 'export * from "@keraia/sources";', true],
    ["packages/kernel/src/core/x.ts", 'type X = import("@keraia/host").X;', true],
    ["packages/kernel/src/core/x.ts", 'import fs from "fs";', true],
    ["packages/kernel/src/core/x.ts", 'import { x } from "../../../sources/src/index.ts";', true],
    ["packages/schema/src/x.ts", 'import { jcs } from "@keraia/kernel/core";', true],
    ["packages/sources/src/x.ts", 'await fetch("https://example.org");', true],
    ["packages/sources/src/x.ts", "const get = fetch;", true],
    ["packages/sources/src/x.ts", "const net = { fetch };", true],
    ["packages/sources/src/x.ts", "await net.fetch(url, request); const stub = { fetch: () => 1 }; interface Net { fetch(url: string): void }", false],
    ["packages/sources/src/x.ts", '// fetch("x")\nconst s = "fetch(1)"; const r = /fetch("/;', false],
    ["packages/sources/src/x.ts", "const s = `${fetch}`;", true],
    ["packages/sources/src/x.ts", "globalThis.fetch(url);", true],
    ["packages/sources/src/x.ts", 'await import("node:https");', true],
    ["packages/sources/src/x.ts", "await import(name);", true],
    ["packages/sources/src/x.ts", 'process.getBuiltinModule("child_process");', true],
    ["packages/sources/src/x.ts", 'Bun.spawn(["ls"]);', true],
    ["packages/sources/src/x.ts", "const { spawn } = Bun;", true],
    ["packages/sources/src/x.ts", 'Bun["spawn"](["ls"]);', true],
    ["packages/sources/src/x.ts", 'import { spawn } from "bun";', true],
    ["packages/tui/src/socket.ts", 'import { request } from "node:http";', false],
    ["packages/tui/src/socket.ts", 'fetch("https://example.org");', true],
    ["packages/tui/src/socket.ts", 'import { spawn } from "node:child_process";', true],
    ["packages/tui/src/launcher.ts", 'import { spawn } from "node:child_process";', false],
    ["packages/tui/src/launcher.ts", 'import { request } from "node:http";', true],
    ["packages/tui/src/index.ts", 'import { spawn } from "node:child_process";', true],
    ["packages/tui/src/index.ts", 'import { request } from "node:http";', true],
    ["packages/tui/src/index.ts", 'import "@keraia/kernel";', true],
    ["packages/tui/src/index.ts", 'import "ink";', false],
    ["packages/cli/src/x.ts", "Bun.TOML.parse(text);", false],
    ["packages/cli/src/x.ts", "Bun.connect(options);", true],
    ["packages/workers/src/x.ts", 'import { spawn } from "node:child_process";', false],
    ["packages/providers/src/claude-cli.ts", 'import { spawn } from "node:child_process";', false],
    ["packages/providers/src/anthropic.ts", 'import { spawn } from "node:child_process";', true],
    ["packages/providers/src/anthropic.ts", 'import Anthropic from "@anthropic-ai/sdk";', false],
    ["packages/providers/src/cli/claude-agent.ts", 'const { query } = await import("@anthropic-ai/claude-agent-sdk");', false],
    ["packages/host/src/x.ts", 'await import("@anthropic-ai/claude-agent-sdk");', true],
    ["packages/host/src/x.ts", 'import Anthropic from "@anthropic-ai/sdk";', true],
    ["packages/host/src/x.ts", 'import { exec } from "@keraia/workers";', true],
    ["packages/server/src/http/listener.ts", "Bun.serve({ unix });", false],
    ["packages/server/src/http/index.ts", "Bun.serve({ unix });", true],
    ["packages/cli/src/x.ts", "Bun.serve({ port });", true],
    ["packages/server/src/http/raw.ts", "Bun.file(path).slice(0, 10);", false],
    ["packages/server/src/read/x.ts", "Bun.file(path);", true],
    ["packages/server/src/client/x.ts", "await fetch(url, { unix });", false],
    ["packages/server/src/client/x.ts", 'import { connect } from "node:net";', true],
    ["packages/server/src/read/x.ts", "await fetch(url);", true],
    ["packages/server/src/read/x.ts", "new Worker(url);", false],
    ["packages/host/src/x.ts", "new Worker(url);", true],
    ["packages/cli/src/serve/x.ts", 'import { spawn } from "node:child_process";', false],
    ["packages/cli/src/x.ts", 'import { spawn } from "node:child_process";', true],
    ["packages/server/src/start/x.ts", 'import { spawn } from "node:child_process";', true],
    ["packages/server/src/start/x.ts", 'import { dlopen } from "bun:ffi";', false],
    ["packages/server/src/read/x.ts", 'import type { State } from "../ports/index.ts"; import { refuse } from "../codes.ts"; import { x } from "./y.ts";', false],
    ["packages/server/src/read/x.ts", 'import { LedgerWriter } from "../writer/writer.ts";', true],
    ["packages/server/src/read/x.ts", 'import type { Server } from "../app.ts";', true],
    ["packages/server/src/ports/x.ts", 'import type { LedgerWriter } from "../writer/writer.ts";', true],
    ["packages/server/src/app.ts", 'import { createLife } from "./life/index.ts";', false],
    ["packages/host/src/loop/x.ts", 'import { audit } from "../verify/index.ts";', true],
    ["packages/host/src/agents/x.ts", 'import { audit } from "../verify/index.ts";', true],
    ["packages/host/src/agents/x.ts", 'import { queued } from "../queue/index.ts";', true],
    ["packages/host/src/agents/x.ts", 'import { gate } from "../release/index.ts";', true],
    ["packages/host/src/agents/x.ts", 'import { barred } from "../loop/index.ts";', false],
    ["packages/host/src/release/x.ts", 'import { audit } from "../verify/index.ts";', false],
    ["packages/host/src/x.ts", 'import type { Server } from "@keraia/server";', true],
    ["packages/server/src/writer/x.ts", "Ledger.open(dir);", false],
    ["packages/server/src/read/x.ts", "Ledger.open(dir);", true],
    ["packages/host/src/loop/x.ts", "Ledger.open(dir);", true],
    ["packages/server/src/commands/x.ts", "deps.writer.commit(decide);", false],
    ["packages/server/src/jobs/x.ts", "deps.writer.commit(decide);", true],
    ["packages/server/src/settings/x.ts", "core.changeover.take(next);", false],
    ["packages/server/src/sessions/x.ts", "core.changeover.sync(fd);", true],
    ["packages/server/src/sessions/x.ts", "changeover.take(next);", true],
    ["packages/server/src/stream/follower.ts", "controller.enqueue(bytes);", false],
    ["packages/server/src/stream/feed.ts", "controller.enqueue(bytes);", true],
    ["packages/server/src/http/x.ts", "HumanContext.of(identity);", false],
    ["packages/server/src/jobs/x.ts", "HumanContext.of(identity);", true],
    ["packages/server/src/seams.ts", "Date.now(); setTimeout(task, 1);", false],
    ["packages/server/src/life/x.ts", "Date.now();", true],
    ["packages/host/src/loop/x.ts", "setTimeout(task, 1);", true],
    ["packages/server/src/life/x.ts", "clock.after(1, task); new Date(clock.now());", false],
    ["packages/kernel/src/core/x.ts", 'eval("1");', true],
    ["packages/kernel/src/core/x.ts", 'new Function("return 1")();', true],
  ];
  for (const [path, code, caught] of cases) test(`${caught ? "refuses" : "allows"} in ${path}: ${code.slice(0, 70)}`, () => assert.equal(violations(path, code).length > 0, caught, violations(path, code).join("; ")));
});

describe("repository", () => {
  test("every source file keeps to its layer", () => {
    const sources = files("packages/*/src/**/*.ts");
    assert.ok(sources.length > 20);
    assert.deepEqual(sources.flatMap((path) => violations(path, read(path)).map((problem) => `${path}: ${problem}`)), []);
  });

  test("manifests agree with the layers, versions are exact, the license is AGPL-3.0-only", () => {
    for (const path of ["package.json", ...files("packages/*/package.json")]) {
      const { name, license, dependencies = {}, devDependencies = {} } = manifest(path);
      assert.equal(license, "AGPL-3.0-only", path);
      for (const [dependency, version] of Object.entries({ ...dependencies, ...devDependencies })) {
        assert.ok(dependency.startsWith("@keraia/") ? version === "workspace:*" : /^\d+\.\d+\.\d+$/.test(version), `${path}: ${dependency}@${version}`);
      }
      const layer = LAYERS[name.replace("@keraia/", "")];
      if (layer) assert.deepEqual(Object.keys(dependencies).filter((dependency) => !layer.external.includes(dependency) && !layer.internal.some((inner) => dependency === `@keraia/${inner}`)), [], path);
    }
  });

  test("no installed package is under the GPL or AGPL", () => {
    const installed = files("node_modules/.bun/*/node_modules/{*,@*/*}/package.json");
    const all = globSync("node_modules/.bun/*/node_modules/{*,@*/*}/package.json", { cwd: ROOT });
    assert.ok(all.length > 0 && installed.length === 0, "the pattern must look inside node_modules");
    for (const path of all) assert.doesNotMatch(String(manifest(path).license), /\bA?GPL/i, path);
  });

  test(`the kernel stays within ${KERNEL_LINE_BUDGET} lines`, () => {
    const lines = files("packages/kernel/src/**/*.ts").reduce((sum, path) => sum + read(path).split("\n").length - 1, 0);
    assert.ok(lines <= KERNEL_LINE_BUDGET, `${lines} lines`);
  });

  test("every law in a LAWS.md names a test that exists", () => {
    const documents = files("packages/*/LAWS.md");
    assert.ok(documents.length >= 2);
    for (const document of documents) {
      const laws = read(document).split("\n").filter((line) => /^\| [A-Z]+\d+\. /.test(line));
      assert.ok(laws.length > 0, document);
      for (const law of laws) {
        const [, file, name] = /\| `([^`]+)`: "(.+)" \|$/.exec(law) ?? [];
        assert.ok(file && name, `${document}: no test in: ${law}`);
        const tests = read(join(dirname(document), file));
        assert.ok(tests.includes(name), `${document}: ${file} has no test "${name}"`);
      }
    }
  });

  test("every code file names its license", () => {
    for (const path of files("{packages,tools,py,eval}/**/*.{ts,tsx,py,sh}")) assert.match(read(path).split("\n").slice(0, 2).join("\n"), path.startsWith("py/verify/") ? /SPDX-License-Identifier: Apache-2\.0/ : /SPDX-License-Identifier: AGPL-3\.0-only/, path);
  });

  test("no email address outside the reserved example domains", () => {
    for (const path of files("{packages,tools,py,eval,schema}/**/*.{ts,tsx,py,sh,json,toml,bib,tex,md}")) {
      const addresses = (read(path).match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi) ?? []).filter((address) => !/@([\w-]+\.)*example\.(org|com|net)$/i.test(address));
      assert.deepEqual(addresses, [], path);
    }
  });
});
