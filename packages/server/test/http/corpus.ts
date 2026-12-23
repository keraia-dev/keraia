// SPDX-License-Identifier: AGPL-3.0-only

// Raw requests with what has to come of them. Half of the table is the behaviour of Bun, which our code relies on, so
// this is also the test for a new version of Bun (catalogue 9, facts 22 and 23).

import { LIMITS } from "../../src/limits.ts";
import { requestText } from "./wire.ts";

export interface Entry {
  readonly what: string;
  readonly bytes: string | Uint8Array;
  /** Status and code of each answer. A refusal without a code is one of Bun. */
  readonly answers: readonly string[];
  /** Whether the connection ends, so that nothing behind these bytes is read. */
  readonly closed: boolean;
  /** How many commands were decided on. */
  readonly decided?: number;
}

const HEALTH = "/v1/health";
const HEAD = "Host: localhost\r\nX-Keraia-Client: wire/0\r\n";
const get = (extra = "", start = `GET ${HEALTH} HTTP/1.1`) => `${start}\r\n${HEAD}${extra}\r\n`;

/** `seen` is a cursor of the ledger. Each command has a key of its own, so that a refused one cannot hide behind another. */
export function corpus(seen: string): Entry[] {
  let count = 0;
  const command = (extra: string, body: string) => `POST /v1/glossary HTTP/1.1\r\n${HEAD}Content-Type: application/json\r\nIdempotency-Key: corpus-${String(count++).padStart(10, "0")}\r\nX-Keraia-Seen: ${seen}\r\n${extra}\r\n${body}`;
  const add = () => `{"add":["W${count}"]}`;
  const sized = (body: string) => `Content-Length: ${body.length}\r\n`;
  const good = () => { const body = add(); return command(sized(body), body); };
  const chunked = "Transfer-Encoding: chunked\r\n";
  const chunk = (text: string) => `${text.length.toString(16)}\r\n${text}\r\n`;
  const refused = (what: string, bytes: string | Uint8Array, status = "400"): Entry => ({ what, bytes, answers: status === "" ? [] : [status], closed: true });
  const answered = (what: string, bytes: string, ...answers: string[]): Entry => ({ what, bytes, answers, closed: false });

  return [
    // Two opinions about where a request ends: whoever stands between us and a client may have the other one.
    refused("Content-Length with Transfer-Encoding", command(`${sized("0\r\n\r\n")}${chunked}`, `0\r\n\r\n${good()}`)),
    refused("Transfer-Encoding before Content-Length", command(`${chunked}Content-Length: 4\r\n`, `0\r\n\r\n${good()}`)),
    refused("two different lengths", command("Content-Length: 5\r\nContent-Length: 6\r\n", "{}    ")),
    refused("a space before the colon", command("Content-Length : 2\r\n", "{}")),
    refused("a folded header", get("X-A: b\r\n c\r\n")),
    refused("NUL in a header", get("X-A: b\0c\r\n")),
    refused("a length with a sign", command("Content-Length: +2\r\n", "{}")),
    refused("a negative length", command("Content-Length: -2\r\n", "{}")),
    refused("a length in hexadecimal", command("Content-Length: 0x2\r\n", "{}")),
    refused("another coding before chunked", command("Transfer-Encoding: gzip, chunked\r\n", "0\r\n\r\n")),
    refused("an unknown coding", command("Transfer-Encoding: xchunked\r\n", "0\r\n\r\n")),
    refused("lines that end in LF alone", `GET ${HEALTH} HTTP/1.1\nHost: localhost\nX-Keraia-Client: wire/0\n\n`, "505"),
    refused("another version of HTTP", get("", `GET ${HEALTH} HTTP/2.0`), "505"),
    refused("the first bytes of TLS", new Uint8Array([0x16, 3, 1, 2, 0, 1, 0, 1, 0xfc, 3, 3, 13, 10, 13, 10])),
    refused("headers of 20 kB", get(`X-A: ${"a".repeat(20_000)}\r\n`), "431"),
    refused("a query string of 20 kB", get("", `GET ${HEALTH}?${"a".repeat(20_000)} HTTP/1.1`), "431"),

    // A body that is refused, with a command behind it that must never be read.
    refused("more than the server reads, then a command", command(`Content-Length: ${LIMITS.refusedBodyBytes + 1}\r\n`, `${"a".repeat(1_000)}${good()}`), "413"),
    refused("a chunk that makes no sense, then a command", command(chunked, `${chunk('{"add":')}ZZ\r\n${good()}`)),
    refused("a chunk that is longer than it says", command(chunked, `3\r\n{"add":["Q7"]}\r\n0\r\n\r\n${good()}`)),
    // Two equal lengths are one length.
    { what: "two equal lengths", bytes: command("Content-Length: 14\r\nContent-Length: 14\r\n", '{"add":["E1"]}'), answers: ["200"], closed: false, decided: 1 },
    { what: "chunks", bytes: command(chunked, `${chunk('{"add"')}${chunk(':["E2"]}')}0\r\n\r\n`), answers: ["200"], closed: false, decided: 1 },
    { what: "one command behind another", bytes: `${good()}${good()}`, answers: ["200", "200"], closed: false, decided: 2 },
    // The rest of a body we did not want is read and thrown away, whatever it looks like.
    answered("a body of the wrong type that looks like a request", requestText("POST", "/v1/glossary", { "Content-Type": "text/plain" }, good()), "415 unsupported_media_type"),
    answered("a body for a path that does not exist", requestText("POST", "/v1/nothing", { "Content-Type": "application/json" }, good()), "404 not_found"),

    // Methods.
    answered("GET with a body", `${get(sized(good()))}${good()}`, "400 invalid_request"),
    answered("GET with two equal lengths", `${get("Content-Length: 5\r\nContent-Length: 5\r\n")}hello`, "400 invalid_request"),
    answered("GET with chunks", `${get(chunked)}${chunk("abc")}0\r\n\r\n`, "400 invalid_request"),
    answered("GET with a length of zero", get("Content-Length: 0\r\n"), "200"),
    ...["TRACE", "OPTIONS", "PUT", "DELETE", "CONNECT"].map((method) => refused(method, get("", `${method} ${HEALTH} HTTP/1.1`), "405 method_not_allowed")),
    refused("HEAD, whose answer has no body", get("", `HEAD ${HEALTH} HTTP/1.1`), "405"),
    refused("CONNECT to another machine", get("", "CONNECT evil.example:443 HTTP/1.1"), "405 method_not_allowed"),
    answered("PATCH where there is only GET", get("Content-Length: 0\r\n", `PATCH ${HEALTH} HTTP/1.1`), "405 method_not_allowed"),
    answered("POST where there is only GET", get("Content-Length: 0\r\n", `POST ${HEALTH} HTTP/1.1`), "405 method_not_allowed"),
    refused("a method Bun does not know", get("", `BREW ${HEALTH} HTTP/1.1`), ""),
    refused("a method in lower case", get("", `get ${HEALTH} HTTP/1.1`), ""),
    refused("OPTIONS for the whole server", get("", "OPTIONS * HTTP/1.1")),

    // A target with an address: the path counts, the address does not.
    answered("an absolute target", get("", `GET http://evil.example${HEALTH} HTTP/1.1`), "200"),
    answered("several requests at once", get() + get("", "GET /v1/nothing HTTP/1.1") + get(), "200", "404 not_found", "200"),
  ];
}
