// SPDX-License-Identifier: AGPL-3.0-only

// Some services know a model under a name that their customer made: a deployment, an inference profile. `alias` is that
// name. It is sent, and it decides nothing else: `model` says who has to answer.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Strict, Text } from "@keraia/schema";
import { type ModelConfig, type ResponseEvent, callRole, createProvider } from "../src/index.ts";
import { ProviderConfigError } from "../src/failure.ts";
import { identify } from "../src/models.ts";
import * as google from "./protocols/google.ts";
import * as openai from "./protocols/openai.ts";
import { type Answer, type Seen, json, serve, sse } from "./support/server.ts";

const ALIAS = "arn:aws:bedrock:eu-central-1:000000000000:application-inference-profile/my-auditor";
const KEY = "my-Private.Key_0123456789";
const TEXT = '{"answer":"yes"}';

interface Way {
  model: string;
  /** What another model of the same vendor is called. */
  other: string;
  path: string;
  answer(model: string): Answer;
  sent(seen: Seen): string;
}
const chunk = (model: string, delta: object, finish_reason: string | null = null) => ({ id: "c1", object: "chat.completion.chunk", created: 1, model, choices: [{ index: 0, delta, finish_reason }] });
const inBody = ({ body }: Seen): string => body["model"] as string;

const WAYS: Partial<Record<ModelConfig["provider"], Way>> = {
  anthropic: {
    model: "claude-opus-5-6", other: "claude-haiku-4-5", path: "", sent: inBody,
    answer: (model) => sse([
      { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 40, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: TEXT } }, { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 9 } }, { type: "message_stop" },
    ]),
  },
  "openai-chat": { model: "gpt-6.2-sol", other: "gpt-5.5", path: "/v1", sent: inBody, answer: (model) => sse([chunk(model, { role: "assistant", content: TEXT }), chunk(model, {}, "stop"), "[DONE]"]) },
  "openai-responses": { model: "gpt-6.2-sol", other: "gpt-5.5", path: "/v1", sent: inBody, answer: (model) => openai.says([openai.message(TEXT)], { model }) },
  gemini: {
    model: "gemini-helium", other: "gemini-2.5-flash", path: "/v1beta",
    sent: ({ path }) => decodeURIComponent(/\/models\/([^/?]+):/.exec(path)![1]!),
    answer: (model) => google.says(google.stop([{ text: TEXT }], "STOP", { model, usageMetadata: google.usageMetadata })),
  },
};

async function asked(provider: ModelConfig["provider"], answer: Answer, more: Partial<ModelConfig> = {}) {
  const { model, path, sent } = WAYS[provider]!;
  await using server = await serve(answer);
  const made = createProvider({ provider, model, alias: ALIAS, base_url: `${server.url}${path}`, api_key_env: "MY_KEY", ...more }, { env: { MY_KEY: KEY } });
  const events: ResponseEvent[] = [];
  const result = await callRole({ provider: made, system: "Judge.", prompt: "Yes?", output: { name: "answer", schema: Strict({ answer: Text }) }, retry: { maxRetries: 0 }, observe: (event) => { events.push(event); } });
  return { made, events, result, sent: server.seen.map(sent) };
}

for (const [name, { model, other, answer }] of Object.entries(WAYS) as [ModelConfig["provider"], Way][]) {
  describe(`${name}: a model that its service knows under an alias`, () => {
    test("is asked for by the alias, and what counts is the name in the answer", async () => {
      const { made, result, sent } = await asked(name, answer(model));
      assert.deepEqual(sent, [ALIAS]);
      assert.ok(result.ok, JSON.stringify(result));
      assert.equal(result.model, model);
      const plain = createProvider({ provider: name, model, base_url: "http://127.0.0.1:9", api_key_env: "MY_KEY" }, { env: { MY_KEY: KEY } });
      assert.deepEqual([made.model, made.family, made.capabilities], [plain.model, plain.family, plain.capabilities], "all that is known about a model is known by its own name");

      const dated = await asked(name, answer(`${model}-20261101`));
      assert.ok(dated.result.ok && dated.result.model === `${model}-20261101`);
    });

    test("is another one if the alias leads to another model", async () => {
      const { result } = await asked(name, answer(other));
      assert.ok(!result.ok && result.failure.kind === "model_mismatch");
      assert.equal(result.model, other);
    });

    test("is unknown if the service only repeats the alias", async () => {
      const { result, events } = await asked(name, answer(ALIAS));
      assert.ok(!result.ok && result.failure.kind === "model_mismatch");
      assert.deepEqual([result.model, result.family], ["unknown", "unknown"]);
      assert.ok(!JSON.stringify(events.filter(({ type }) => type === "response_meta")).includes("my-auditor"));
    });

    test("does not show the alias in an error", async () => {
      const message = `no access to ${ALIAS}`;
      const { result, events } = await asked(name, json(403, name === "gemini" ? { error: { code: 403, message, status: "PERMISSION_DENIED" } } : { type: "error", error: { type: "permission_error", message } }));
      assert.ok(!result.ok && result.failure.kind === "outage");
      assert.match(result.failure.detail, /no access to \[redacted\]/);
      assert.ok(!JSON.stringify([result, events]).includes("my-auditor"));
    });
  });
}

test("an alias that is a name of the model itself is as good as that name", () => {
  const config = { model: "gpt-6.2-sol", alias: "gpt-6.2-sol-2026-11-01" };
  assert.deepEqual(identify(config, "gpt-6.2-sol-2026-11-01"), { model: "gpt-6.2-sol-2026-11-01", family: "openai/gpt" });
  assert.deepEqual(identify({ ...config, alias: "gpt-5.5" }, "gpt-5.5"), { model: "unknown", family: "unknown" }, "the deployment may be called like another model");
});

test("the programs of the vendors know no alias, and nobody is left to believe it", () => {
  for (const provider of ["claude-cli", "codex-cli"] as const) {
    assert.throws(() => createProvider({ provider, model: "claude-opus-5-6", alias: "mine" }, { env: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-INVENTED" } }), (error: Error) => error instanceof ProviderConfigError && error.setting === "alias");
  }
});
