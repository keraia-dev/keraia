// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:http";
import { type AddressInfo, connect, createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { startThrottle } from "../src/throttle.ts";

const SHIM = join(import.meta.dirname, "../shim");
const folder = mkdtempSync(join(tmpdir(), "check-bib-eval-"));
const seen: { url: string; at: number }[] = [];
let server: Server;
let origin = "";

before(async () => {
  server = createServer((request, response) => {
    seen.push({ url: request.url!, at: Date.now() });
    if (request.url === "/moved") response.writeHead(302, { location: "/here" }).end();
    else response.writeHead(request.url === "/busy" ? 429 : 200).end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.close(); rmSync(folder, { recursive: true, force: true }); });

async function python(code: string, log: string): Promise<string> {
  const script = join(folder, "tool.py");
  writeFileSync(script, `# SPDX-License-Identifier: AGPL-3.0-only\nimport sys, urllib.request, urllib.error\ndef get(path, **headers):\n    try:\n        return urllib.request.urlopen(urllib.request.Request("${origin}" + path, headers=headers)).status\n    except urllib.error.HTTPError as error:\n        return error.code\n${code}`);
  const child = spawn("python3", [script], { env: { PATH: process.env["PATH"], PYTHONPATH: SHIM, EVAL_NETLOG: log, PYTHONDONTWRITEBYTECODE: "1" } });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data: Buffer) => { output += data.toString(); });
  await new Promise((resolve) => child.once("close", resolve));
  return output;
}

describe("the programs in Python", () => {
  test("every attempt is counted, with redirects, refusals and failures", async () => {
    const log = join(folder, "one.jsonl");
    assert.equal(await python('print(get("/a"), get("/moved"), get("/busy"))\ntry:\n    urllib.request.urlopen("http://127.0.0.1:1/")\nexcept OSError: print("down")\n', log), "200 200 429\ndown\n");
    const lines = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { url: string; status?: number; error?: string });
    assert.deepEqual(lines.map(({ url, status, error }) => [url.replace(origin, ""), status ?? error]), [["/a", 200], ["/moved", 302], ["/here", 200], ["/busy", 429], ["http://127.0.0.1:1/", "URLError"]]);
  });

  test("two requests to one service keep its distance", async () => {
    seen.length = 0;
    await python('for i in range(4): get(f"/{i}")\n', join(folder, "two.jsonl"));
    for (const [i, { at }] of seen.entries()) if (i > 0) assert.ok(at - seen[i - 1]!.at >= 180, `${at - seen[i - 1]!.at} ms`);
    const pace = await python('import sitecustomize as s\nfor url in ["https://api.crossref.org/works?query=a", "https://api.crossref.org/works/10.1/a", "https://export.arxiv.org/api/query?id_list=1", "https://api.semanticscholar.org/graph/v1/x", "https://dblp.org/search/publ/api?q=a"]: print(s.interval(url)[1])\n', join(folder, "three.jsonl"));
    assert.deepEqual(pace.trim().split("\n").map(Number), [1, 0.2, 3.1, 1.1, 1]);
  });

  test("a request with an email address is not sent", async () => {
    seen.length = 0;
    const [person, reserved] = [["someone", "keraia.dev"].join("@"), "tool@example.org"];
    const output = await python(`for path, agent in [("/x?mailto=${person.replace("@", "%40")}", "a"), ("/x", "tool (mailto:${person})")]:\n    try: get(path, **{"User-Agent": agent})\n    except RuntimeError as error: print("refused")\nprint(get("/ok?mailto=${reserved}"))\n`, join(folder, "four.jsonl"));
    assert.equal(output, "refused\nrefused\n200\n");
    assert.deepEqual(seen.map(({ url }) => url), [`/ok?mailto=${reserved}`]);
  });
});

test("what goes through the tunnel to a slow registry keeps the distance, and arrives whole", async (t) => {
  const pieces: { text: string; at: number }[] = [];
  const upstream = createTcpServer((socket) => { socket.on("error", () => {}).on("data", (data) => { pieces.push({ text: data.toString(), at: Date.now() }); socket.write("seen"); }); });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const throttle = await startThrottle({ "127.0.0.1": 150 });
  const client = connect(Number(new URL(throttle.url).port), "127.0.0.1");
  t.after(() => { client.destroy(); throttle.stop(); upstream.close(); });
  const next = () => new Promise<string>((resolve) => { client.once("data", (data) => resolve(data.toString())); });
  client.write(`CONNECT 127.0.0.1:${(upstream.address() as AddressInfo).port} HTTP/1.1\r\n\r\n`);
  assert.match(await next(), /^HTTP\/1\.1 200 /);
  for (const text of ["one", "two", "three"]) { client.write(text); assert.equal(await next(), "seen"); }
  assert.deepEqual(pieces.map(({ text }) => text), ["one", "two", "three"]);
  for (const [i, { at }] of pieces.entries()) if (i > 0) assert.ok(at - pieces[i - 1]!.at >= 140, `${at - pieces[i - 1]!.at} ms`);
});
