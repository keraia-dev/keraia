// SPDX-License-Identifier: AGPL-3.0-only

// HTTP. Phase 1. One path for every request on every listener, in the order of README 4.2 and catalogue 6.5.

import { newUlid } from "@keraia/kernel/core";
import { errorEntry, isErrorCode, refuse } from "../codes.ts";
import { CONTRACT, type CommandOperation, type ErrorCode, type ErrorDetails, OPERATIONS, type Ok, type Operation, type QueryOperation, contract } from "../contract/index.ts";
import { factsOf } from "../fault.ts";
import type { Limits } from "../limits.ts";
import { type CommandHandler, type Http, HumanContext, type Life, type Plain, type Projected, type Raw, Refusal } from "../ports/index.ts";
import type { Seams } from "../seams.ts";
import { SOCKET, type Transport, admit, allowedOrigin, checkToken, isPreflight, letRead, preflightAnswer, tcpTransport } from "./admission.ts";
import { RefusalWithHeaders, errorAnswer, json, quietly, withCommonHeaders } from "./answers.ts";
import { decodeParams, parseBody, readBody } from "./decode.ts";
import { type Listener, type ListenerOptions, listenOnPort, listenOnSocket } from "./listener.ts";
import { match } from "./router.ts";

export interface HttpDeps extends Pick<Seams, "clock" | "random" | "log"> {
  readonly life: Pick<Life, "status" | "onLeaving">;
  /** Answered in every state, also before `open`. */
  readonly health: () => Ok<"getHealth">;
  readonly limits: Limits;
}
type App = Parameters<Http["open"]>[0];

const METHODS = [...new Set([...OPERATIONS.values()].map(({ method }) => method))];
const TOKEN_BYTES = 32;

export function createHttp({ clock, random, log, life, health, limits }: HttpDeps): Http {
  let app: App | undefined;
  let listener: Listener | undefined;
  const slots = { general: 0, reserved: 0 };
  let idle: (() => void) | undefined;
  /** Fires when no request may begin to act any more. */
  const leaving = new AbortController();

  const failed = (error: unknown, requestId: string, command: boolean): Response => {
    log.write("error", "request_failed", { request: requestId, ...factsOf(error) });
    return errorAnswer("internal", { command, requestId });
  };

  async function handle(request: Request, transport: Transport): Promise<Response> {
    const requestId = newUlid({ now: () => clock.now(), random });
    const command = request.method !== "GET";
    const page = allowedOrigin(request.headers, transport);
    let response: Response;
    try {
      admit(request.headers, transport);
      response = page !== undefined && isPreflight(request) ? preflightAnswer(METHODS) : await route(request, transport);
    } catch (error) {
      response = refused(error, request, requestId, command);
    }
    withCommonHeaders(response);
    return page === undefined ? response : letRead(response, page);
  }

  function refused(error: unknown, { headers }: Request, requestId: string, command: boolean): Response {
    if (!(error instanceof Refusal) || !isErrorCode(error.code)) return failed(error, requestId, command);
    const key = command ? headers.get("idempotency-key") : null;
    const said = key !== null && errorEntry(error.code).applied === "no" ? unlessRecorded(error, key) : error;
    return errorAnswer(said.code as ErrorCode, { command, requestId, details: said.details as ErrorDetails | undefined, ...(error instanceof RefusalWithHeaders && { headers: error.headers }) });
  }

  /** "Not recorded" is said about the key, not about this attempt. So somebody has to have looked for it in the ledger. */
  function unlessRecorded(refusal: Refusal, key: string): Refusal {
    if (!app) return absent();
    return app.commands.knows(key) ? refuse("idempotency_key_reused") : refusal;
  }

  /** Before the ledger is open, which after an interrupted start it never will be. */
  const absent = () => (life.status.state === "stopping" ? refuse("stopping") : refuse("starting", life.status.progress ?? {}));

  async function route(request: Request, transport: Transport): Promise<Response> {
    const { headers, method, url } = request;
    checkToken(headers, transport);
    const start = url.indexOf("/", url.indexOf("//") + 2);
    const [path = "", query = ""] = splitOnce(url.slice(start), "?");
    const matched = match(method, path);
    // Behind a CONNECT Bun takes everything for the content of a tunnel, so nothing more would be answered there.
    if (!METHODS.includes(method)) throw new RefusalWithHeaders(refuse("method_not_allowed"), { Allow: matched && "allow" in matched ? matched.allow : METHODS.join(", "), Connection: "close" });
    if (!matched) throw refuse("not_found");
    if ("allow" in matched) throw new RefusalWithHeaders(refuse("method_not_allowed"), { Allow: matched.allow });
    const { operation, segments } = matched;
    if (contract.problems(CONTRACT.headers.client, headers.get("x-keraia-client")).length > 0) throw refuse("client_header_required");
    if (headers.has("upgrade")) throw refuse("invalid_request", { fields: [{ path: "", problem: "this server speaks HTTP/1.1 only" }] });
    if (operation.id === "getHealth") {
      // Answers at once and in every state, so it needs no slot.
      refuseBody(request);
      decodeParams(operation, segments, query);
      return json(200, health());
    }
    const leave = enter(operation);
    try {
      const running = present();
      // Checked against the contract, so it has the type of the operation, whichever that is.
      const params = decodeParams(operation, segments, query) as never;
      return operation.body === null ? await inTime(answerQuery(running, operation, params, request, transport)) : await answerCommand(running, operation, params, request);
    } finally {
      leave();
    }
  }

  function enter({ reserved, errors }: Operation): () => void {
    const kind = slots.general < limits.requests ? "general" : "reserved";
    // The two stops are never too many: their contract has no `overloaded`.
    if (kind === "reserved" && !(reserved && slots.reserved < limits.reservedRequests) && "overloaded" in errors) throw refuse("overloaded");
    slots[kind]++;
    return () => {
      slots[kind]--;
      if (slots.general + slots.reserved === 0) idle?.();
    };
  }

  /** The app, if the server is in a state that serves requests. `read_only` is left to the commands. */
  function present(): App {
    const { state } = life.status;
    if (state === "starting" || !app) throw absent();
    if (state === "stopping") throw refuse("stopping");
    return app;
  }

  /** An answer nobody waits for any more must not hold a slot. */
  function inTime(work: Promise<Response>): Promise<Response> {
    return new Promise((resolve, reject) => {
      const cancel = clock.after(limits.queryMs, async () => {
        // A machine that slept wakes up with this timer, although the answer may be there.
        await clock.turn();
        reject(refuse("overloaded"));
      });
      work.then(resolve, reject).finally(cancel);
    });
  }

  async function answerQuery({ routes, queries }: App, { id, ok }: Operation, params: never, request: Request, { token }: Transport): Promise<Response> {
    refuseBody(request);
    const route = routes[id as QueryOperation] as Plain<QueryOperation> | Projected<QueryOperation> | Raw<QueryOperation> | undefined;
    if (!route) throw refuse("not_implemented");
    if ("respond" in route) {
      const response = await route.respond({ params, headers: request.headers, signal: request.signal });
      return ok.media === "text/event-stream" ? quietly(response, (error) => log.write("error", "stream_failed", factsOf(error))) : response;
    }
    if ("answer" in route) {
      const body = await route.answer({ params });
      // What it takes to be let in belongs to the listener.
      return json(200, id === "getCapabilities" ? { ...body, authentication: token === undefined ? "none" : "token" } : body);
    }
    const { body, etag } = await queries.run(route, id as QueryOperation, { params });
    if (etag !== undefined && request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { ETag: etag } });
    return json(200, body, etag === undefined ? {} : { ETag: etag });
  }

  async function answerCommand({ routes, commands, identity }: App, operation: Operation, params: never, request: Request): Promise<Response> {
    const { headers } = request;
    if (!/^application\/json(?:\s*;\s*charset="?utf-8"?)?$/i.test(headers.get("content-type") ?? "") || headers.has("content-encoding")) throw refuse("unsupported_media_type");
    const maxBytes = operation.id === "checkBibliography" ? limits.published.bibliographyBytes : limits.published.requestBodyBytes;
    const body = parseBody(await readBody(request, { maxBytes, withinMs: limits.bodyMs, clock, leaving: leaving.signal }), limits.jsonDepth);
    const id = operation.id as CommandOperation;
    const route = routes[id] as { command: CommandHandler<CommandOperation, unknown> } | undefined;
    if (!route) throw refuse("not_implemented");
    const human = operation.actsAsHuman ? HumanContext.of(identity) : null;
    // Without the signal of the request: a client that hangs up cancels nothing.
    const answer = await commands.run(route.command, { operation: id, params, body, key: headers.get("idempotency-key"), seen: headers.get("x-keraia-seen") }, human);
    const { job } = answer.body as { job?: { job: string } };
    return json(operation.ok.status, answer.body, { ...(answer.replayed && { "Idempotency-Replayed": "true" }), ...(operation.ok.status === 202 && job && { Location: `/v1/jobs/${job.job}` }) });
  }

  const optionsFor = (transport: Transport): ListenerOptions => ({
    maxBodyBytes: limits.refusedBodyBytes, idleSeconds: limits.stalledConnectionMs / 1_000,
    handle: (request) => handle(request, transport),
    failed: (error) => withCommonHeaders(failed(error, newUlid({ now: () => clock.now(), random }), true)),
  });

  return {
    async listen(socket, tcp) {
      life.onLeaving("commands", () => {
        leaving.abort();
        return slots.general + slots.reserved === 0 ? undefined : new Promise<void>((resolve) => { idle = resolve; });
      });
      listener = listenOnSocket(socket, optionsFor(SOCKET));
      life.onLeaving("listener", () => listener?.close());
      if (!tcp) return undefined;
      const token = Buffer.from(random(TOKEN_BYTES)).toString("base64url");
      const ports = await listenOnPort(tcp.port, optionsFor(tcpTransport(tcp.port, token, tcp.origins)));
      life.onLeaving("listener", () => ports.close());
      return { port: tcp.port, token };
    },
    rebind(socket) {
      // First, because closing removes whatever has the path of the socket by then.
      const before = listener?.close();
      const next = listenOnSocket(socket, optionsFor(SOCKET));
      listener = { close: async () => { await Promise.all([before, next.close()]); } };
    },
    open(parts) { app = parts; },
  };
}

function refuseBody({ headers }: Request): void {
  // Two equal lengths arrive as "5, 5".
  if (headers.has("transfer-encoding") || (headers.get("content-length") ?? "0") !== "0") throw refuse("invalid_request", { fields: [{ path: "", problem: "a query has no body" }] });
}

function splitOnce(text: string, separator: string): string[] {
  const at = text.indexOf(separator);
  return at === -1 ? [text] : [text.slice(0, at), text.slice(at + separator.length)];
}
