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
const KERNEL_LINE_BUDGET = 8000;

/** Which workspace packages and which npm packages each package may use. */
const LAYERS: Record<string, { internal: string[]; external: string[] }> = {
  schema: { internal: [], external: ["@sinclair/typebox"] },
  kernel: { internal: ["schema"], external: [] },
  workers: { internal: ["kernel", "schema"], external: [] },
  sources: { internal: ["kernel", "workers", "schema"], external: [] },
  providers: { internal: ["schema"], external: ["@anthropic-ai/sdk", "openai"] },
  host: { internal: ["kernel", "sources", "providers", "schema"], external: [] },
  tui: { internal: [], external: ["ink", "react", "string-width"] },
  cli: { internal: ["schema", "kernel", "workers", "sources", "providers", "host"], external: [] },
};

const mayUseNetwork = (path: string) => path.startsWith("packages/kernel/src/net/") || path.startsWith("packages/providers/src/");
const mayStartProcesses = (path: string) => path === "packages/tui/src/launcher.ts" || path.startsWith("packages/workers/src/") || /^packages\/providers\/src\/.*cli/.test(path);
/** The trusted base and its schemas run on plain Node as well. */
const isPortable = (path: string) => /^packages\/(kernel|schema)\//.test(path);

const NETWORK_MODULES = /^node:(http|https|http2|net|tls|dns|dns\/promises|dgram)$/;
const PROCESS_MODULES = /^node:child_process$/;
/** Ways around the other rules: loading modules by name, running strings as code, other threads. */
const FORBIDDEN_MODULES = /^(node:(module|vm|worker_threads|cluster|inspector|inspector\/promises|repl|wasi)|bun)$/;
const NETWORK_GLOBALS = new Set(["fetch", "WebSocket", "EventSource", "XMLHttpRequest"]);
const FORBIDDEN_GLOBALS = new Set(["globalThis", "global", "eval", "Function", "require", "Deno"]);
const FORBIDDEN_MEMBERS = new Set(["getBuiltinModule", "binding", "dlopen", "createRequire"]);
const BUN_PROCESS = new Set(["spawn", "spawnSync", "$"]);
const BUN_HARMLESS = new Set(["TOML", "version", "argv", "main"]);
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
          else if (!BUN_HARMLESS.has(member)) found.push(`Bun.${member} is not on the list of harmless members`);
        }
        break;
      }
      case SyntaxKind.Identifier: {
        const name = textOf(node);
        const isMember = parent !== undefined && ((parent.kind === SyntaxKind.PropertyAccessExpression && position > 0) || (MEMBER_NAMES.has(parent.kind) && position === 0));
        if (isMember) break;
        if (NETWORK_GLOBALS.has(name) && !mayUseNetwork(path)) found.push(`global ${name}`);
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
    ["packages/host/src/x.ts", 'import Anthropic from "@anthropic-ai/sdk";', true],
    ["packages/host/src/x.ts", 'import { exec } from "@keraia/workers";', true],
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
