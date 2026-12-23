// SPDX-License-Identifier: AGPL-3.0-only

// The installed Claude Code, for people with a subscription (spec 7.6). A request with tools goes to it as an agent, in
// step with our loop (claude-agent.ts). One without tools is a question: `claude -p`, which answers once and ends.

import type Anthropic from "@anthropic-ai/sdk";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { readMessage } from "../anthropic.ts";
import { asPrompt } from "../envelope.ts";
import { Failure, ProviderConfigError } from "../failure.ts";
import { type NativeRequest, callAsText } from "../lower.ts";
import { parseJson } from "../schema.ts";
import { type Adapter, type RawEvent, type StreamOptions, besides, defineProvider } from "../stream.ts";
import { systemTime } from "../time.ts";
import type { ModelConfig, Provider } from "../types.ts";
import { openClaude } from "./claude-agent.ts";
import {
  ANSWER_TOOL, BARE, type ClaudeClient, type Given, Listener, Records, type Stage, admit, answerEvents, asLine, askAll, checkPlanted, checkSurvey, clientConfinement, clientEnv, clientReach, constantsOf, hiddenAddresses, isMessagesCall, plant,
  readAccount, rehearsed, requestProblem, surveyor, takeTurn,
} from "./claude-client.ts";
import type { Confinement } from "./confine.ts";
import { converse } from "./conversation.ts";
import { checkConfinement } from "./probe.ts";
import { type Env, findProgram, makeWorkspace, runLines } from "./process.ts";
import { type Json, rehearsalAnswer, rehearsalRequest, rehearse } from "./rehearsal.ts";

export function claudeCli(config: ModelConfig, env: Env, { confinement = {}, ...options }: StreamOptions & { confinement?: Confinement } = {}): Provider {
  if (config.base_url !== undefined) throw new ProviderConfigError("claude-cli talks to Anthropic only: leave base_url out", "base_url");
  if (config.api_key_env !== undefined) throw new ProviderConfigError("claude-cli uses the login that was made in Claude Code: leave api_key_env out, or use the anthropic provider with a key", "api_key_env");
  const program = findProgram("claude", env);
  const client: ClaudeClient = { program, env, model: config.model, confinement };
  let agent: Adapter | undefined;
  return defineProvider(config, async function* (request, signal, alive) {
    if (request.system.trim() === "") throw new Failure("invalid_request", "claude-cli needs a system prompt: without one the client uses its own");
    if (request.tools.length > 0) return yield* (agent ??= converse(openClaude(config, env, confinement), { time: options.time ?? systemTime }))(request, signal, alive);
    await checkConfinement(env, confinement, signal);
    const constants = await rehearsed(program, ["question", config.model, request.output !== undefined, request.effort], signal, (stop) => rehearseClaude(client, request, stop));
    yield* ask(client, request, { constants }, signal, alive);
  }, { ...options, hidden: hiddenAddresses });
}

/** Our only text in it is the rules; the client passes the schema on as the parameters of a tool of its own. */
const givenOf = (model: string, { system, messages, output, effort }: NativeRequest): Given => ({
  model, system, effort, tools: output ? [{ name: ANSWER_TOOL, input_schema: output.schema }] : [], turns: [{ text: asPrompt(messages) }],
});

interface Terms {
  /** What the client added of its own in the rehearsal; it must not add anything else now. */
  constants?: string;
  /** Only in a rehearsal. */
  stage?: Stage;
}

async function* ask({ program, env, confinement, model }: ClaudeClient, request: NativeRequest, { constants, stage }: Terms, signal: AbortSignal, alive: () => void = () => {}): AsyncGenerator<RawEvent> {
  const space = makeWorkspace();
  let endTurn = () => {};
  let records: Records | undefined;
  try {
    const sent = records = new Records(space);
    if (!stage) endTurn = await takeTurn(signal);
    const systemFile = join(space.home, "system.txt");
    writeFileSync(systemFile, request.system);
    if (stage) plant(space);
    const given = givenOf(model, request);
    let input: Writable | undefined;
    const late = new AbortController();
    const lines = runLines({
      program, cwd: space.work, confinement: clientConfinement(confinement, stage), reach: clientReach(env, space, stage), read: "stdout", env: clientEnv(env, space, stage, request.maxOutput),
      input: (stdin) => { input = stdin; askAll(stdin); },
      args: [
        ...BARE, "--system-prompt-file", systemFile, "--model", model, ...(request.effort ? ["--effort", request.effort] : []),
        // The first answer uses the budget up, so the client cannot go on after a cut (with `--max-turns 1` it does). With a
        // schema that would lose its end, and the attempts it may make do the same.
        ...(request.output ? ["--json-schema", JSON.stringify(request.output.schema)] : ["--max-budget-usd", "0.000001"]),
      ],
    }, AbortSignal.any([signal, late.signal]), alive);
    const handOver = () => { endTurn(); sent.release(); input?.end(asLine({ type: "user", message: { role: "user", content: [{ type: "text", text: asPrompt(request.messages) }] } })); };
    const answer = readMessage(messageEvents(lines, { records: sent, given, constants, stage, handOver, giveUp: () => late.abort() }));
    for await (const event of request.output ? callAsText(answer, ANSWER_TOOL) : answer) {
      if (event.type !== "stop") {
        yield event;
        continue;
      }
      const unasked = sent.book();
      // The next request carries the conversation as text, so the native turn is of no use.
      yield { type: "stop", reason: event.reason, raw: event.raw, ...(unasked > 0 && { unasked }) };
    }
    if (stage) checkPlanted(space);
  } catch (error) {
    // The client has ended, so nothing comes after these.
    throw besides(error as Error, records?.left ?? 0);
  } finally {
    endTurn();
    space.dispose();
  }
}

interface Watch { records: Records; given: Given; constants: string | undefined; stage: Stage | undefined; handOver: () => void; giveUp: () => void }

/** The first answer of the model, as the API sent it. */
async function* messageEvents(source: AsyncGenerator<string>, { records, given, constants, stage, handOver, giveUp }: Watch): AsyncGenerator<Anthropic.RawMessageStreamEvent> {
  const collect = surveyor();
  let listener: Listener | undefined;
  let ended = false;
  for await (const line of source) {
    const parsed = parseJson(line);
    if (!parsed.ok) continue;
    const message = parsed.value as Json;
    if (message["type"] === "control_response") {
      const survey = listener ? undefined : collect(message);
      if (!survey) continue;
      checkSurvey(survey, []);
      const account = readAccount(survey, stage);
      if (!stage) admit(account);
      listener = new Listener({ account, tools: [ANSWER_TOOL], stage });
      handOver();
    } else if (message["type"] === "stream_event") {
      const event = message["event"] as Anthropic.RawMessageStreamEvent;
      // The client gives a stream that broke off an ending of its own, without a reason and with a usage of zero. Its result says what happened.
      if (event.type === "message_delta") ended = event.delta.stop_reason !== null;
      if (!ended && (event.type === "message_delta" || event.type === "message_stop")) continue;
      if (event.type === "message_start") await records.check(given, constants, stage);
      if (event.type === "message_stop") {
        // Whether the plan has paid for this answer it says right behind it, unless its budget is used up.
        const timer = setTimeout(giveUp, BEHIND_MS);
        await behind(source, listener).catch(() => { /* the answer is complete all the same */ });
        clearTimeout(timer);
        yield event;
        return;
      }
      yield event;
    } else if (message["type"] === "result") {
      throw listener ? await records.judge(listener.failure(message), given, stage) : new Failure("transport", "claude ended before it had answered our questions");
    } else listener?.hear(message);
  }
  throw new Failure("transport", "claude ended before its answer was complete");
}

const BEHIND_MS = 1_000;
/** Hears what comes behind the answer, as far as it says something about the limits of the plan. */
async function behind(lines: AsyncIterator<string>, listener: Listener | undefined): Promise<void> {
  for (let next = await lines.next(); !next.done; next = await lines.next()) {
    const parsed = parseJson(next.value);
    const message = (parsed.ok ? parsed.value : {}) as Json;
    if (message["type"] === "rate_limit_event") return listener?.hear(message);
    if (message["type"] === "result") return;
  }
}

/** Returns what the client adds of its own, for comparison with the real requests. */
export async function rehearseClaude(client: ClaudeClient, real: NativeRequest, signal: AbortSignal): Promise<string> {
  const request = rehearsalRequest(real);
  const withSchema = request.output !== undefined;
  const given = givenOf(client.model, request);
  const expected = rehearsalAnswer(withSchema);
  const block = withSchema ? { type: "tool_use", id: "toolu_1", name: ANSWER_TOOL, input: {} } : { type: "text", text: "" };
  const delta = withSchema ? { type: "input_json_delta", partial_json: expected } : { type: "text_delta", text: expected };
  let constants = "";
  await rehearse("claude", {
    run: (url, stop) => ask(client, request, { stage: { url } }, stop),
    isModelCall: isMessagesCall, expected,
    problem(body) {
      constants = constantsOf(body);
      return requestProblem(body, given);
    },
    answer: () => answerEvents(client.model, [{ block, delta }], withSchema ? "tool_use" : "end_turn"),
  }, signal);
  return constants;
}
