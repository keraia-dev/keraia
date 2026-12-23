// SPDX-License-Identifier: AGPL-3.0-only

// A real browser and the server of whoever wants something from us. Nothing is downloaded for it: a machine without a
// headless Chromium skips these tests, and the tables beside them say the same about single requests.

import { spawn } from "node:child_process";
import { globSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

const ofPlaywright = ["Library/Caches", ".cache"].flatMap((folder) => globSync(join(homedir(), folder, "ms-playwright/chromium_headless_shell-*/*/*headless*shell")));
const BROWSER = ofPlaywright.sort().at(-1) ?? ["chrome-headless-shell", "chromium", "google-chrome"].map((name) => Bun.which(name)).find((path) => path !== null);

/** Options of a test that needs the browser. Its start may take a while on a busy machine. */
export const IN_BROWSER = { skip: BROWSER === undefined ? "this machine has no headless Chromium" : false, timeout: 60_000 };

/** Opens a page until the test file ends. Every name below `.example` is this machine, and no other name leads anywhere. */
export function browse(url: string): void {
  const profile = mkdtempSync(join(tmpdir(), "krs-browser-"));
  const browser = spawn(BROWSER!, [
    "--headless", "--disable-gpu", "--no-first-run", "--disable-background-networking", `--user-data-dir=${profile}`,
    "--host-resolver-rules=MAP *.example 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
    // Keeps it open, and ends it together with this process.
    "--remote-debugging-pipe",
    // Its own sandbox needs rights that containers do not give, and all pages are ours.
    ...(process.platform === "linux" ? ["--no-sandbox"] : []), url,
  ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const ended = new Promise((resolve) => { browser.once("close", resolve); });
  after(async () => {
    browser.kill("SIGKILL");
    await ended;
    rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
}

/** Waits for something that a browser does. */
export async function until(isSo: () => boolean, what: () => string): Promise<void> {
  for (const end = performance.now() + 45_000; !isSo(); await Bun.sleep(5)) if (performance.now() > end) throw new Error(what());
}

export interface Site {
  readonly port: number;
  /** HTML by path. */
  readonly pages: Record<string, string>;
  /** What the pages have sent back, in the order of its arrival. */
  readonly reports: unknown[];
  close(): Promise<void>;
}

export function site(port = 0): Site {
  const pages: Record<string, string> = {};
  const reports: unknown[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port,
    async fetch(request) {
      if (request.method === "POST") reports.push(await request.json());
      return new Response(request.method === "GET" ? pages[new URL(request.url).pathname] : null, { headers: { "Content-Type": "text/html; charset=utf-8", "Access-Control-Allow-Origin": "*" } });
    },
  });
  const close = () => server.stop(true);
  after(close);
  return { port: server.port!, pages, reports, close };
}

/** A page with a script. `values` are constants in it. */
export const page = (values: Record<string, unknown>, script: string): string =>
  `<!doctype html><meta charset="utf-8"><body><script type="module">\n${Object.entries(values).map(([name, value]) => `const ${name} = ${JSON.stringify(value)};\n`).join("")}${script}\n</script>`;
