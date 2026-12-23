// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type Availability, DEFAULT_AUDITOR, type ModelConfig, type ProviderFailure, SERVICES, abilitiesOf, collect, createProvider, fitOf, problemOf, providerFor, recommendAuditor, respond, sameFamily, serviceOf, tell } from "../../src/index.ts";
import { json, serve } from "../support/server.ts";

const entry = (service: string, model: string, more: object = {}): ModelConfig => ({ provider: "openai-chat", service, model, ...more }) as ModelConfig;
const ready = (...services: string[]): Availability[] => SERVICES.map(({ id, kind }) => ({ service: id, state: services.includes(id) ? "ready" : kind === "local" ? "not_running" : "key_missing" }));

describe("whether a model suits a role", () => {
  test("a writer needs tools or a schema, every other role an object of a given shape", () => {
    assert.deepEqual(fitOf("generator", entry("google", "gemini-helium")), { fit: "yes" });
    assert.deepEqual(fitOf("auditor", entry("google", "gemini-helium")), { fit: "yes" });
    assert.deepEqual(fitOf("generator", entry("siliconflow", "openai/gpt-oss-120b")), { fit: "no", reason: "no_tools" });
    // It can only be asked for the shape, and our own check decides.
    assert.deepEqual(fitOf("auditor", entry("deepseek", "deepseek-flash")), { fit: "weak", reason: "no_structured_output" });
    assert.deepEqual(fitOf("generator", entry("deepseek", "deepseek-flash")), { fit: "yes" });
    assert.deepEqual(fitOf("auditor", entry("groq", "openai/gpt-oss-120b")), { fit: "yes" });
    assert.deepEqual(fitOf("checker", entry("google", "gemini-helium", { capabilities: { context_window: 8_000 } })), { fit: "weak", reason: "small_context" });
  });

  test("a colleague searches and reads like the writer, so it needs what the writer needs", () => {
    for (const config of [entry("google", "gemini-helium"), entry("siliconflow", "openai/gpt-oss-120b"), entry("deepseek", "deepseek-flash"), entry("google", "gemini-9")]) assert.deepEqual(fitOf("colleague", config), fitOf("generator", config), config.model);
  });

  test("a model nobody knows is weak, not refused, and what a person declares counts", () => {
    assert.deepEqual(fitOf("generator", entry("google", "gemini-9")), { fit: "weak", reason: "unknown_model" });
    const own = { provider: "openai-chat", model: "mine", base_url: "http://192.168.1.5:9000/v1" } as ModelConfig;
    assert.deepEqual(fitOf("auditor", own), { fit: "weak", reason: "unknown_model" });
    assert.deepEqual(fitOf("generator", own), { fit: "no", reason: "no_tools" });
    assert.deepEqual(fitOf("generator", { ...own, capabilities: { structured_output: "json_schema", context_window: 128_000 } }), { fit: "yes" });
  });

  test("a role that the terms of a service forbid is refused, whatever the model can do", () => {
    const google = serviceOf("google") as { forbids?: readonly string[] };
    google.forbids = ["auditor"];
    try {
      assert.deepEqual([fitOf("auditor", entry("google", "gemini-helium")), fitOf("generator", entry("google", "gemini-helium"))], [{ fit: "no", reason: "terms_forbid" }, { fit: "yes" }]);
    } finally {
      delete google.forbids;
    }
  });

  test("the abilities say how a shape is asked for", () => {
    const how = (service: string, model: string) => abilitiesOf(entry(service, model)).structuredOutput;
    assert.deepEqual([how("google", "gemini-helium"), how("groq", "openai/gpt-oss-120b"), how("deepseek", "deepseek-flash")], ["schema", "tool", "prompt"]);
  });
});

describe("the recommendation of an auditor", () => {
  test("is the owner's default, with the reason and the warning about its free plan", () => {
    // Only through its own protocol can a request forbid Google to store it.
    assert.deepEqual([DEFAULT_AUDITOR.service, DEFAULT_AUDITOR.provider, DEFAULT_AUDITOR.model, DEFAULT_AUDITOR.decided], ["google", "gemini", "gemini-helium", "2026-12-23"]);
    const advice = recommendAuditor(entry("anthropic", "claude-opus-5-6", { provider: "anthropic" }), ready("anthropic", "google"));
    assert.deepEqual([advice.service, advice.provider, advice.model, advice.reason], ["google", "gemini", "gemini-helium", "default_auditor"]);
    assert.match(advice.message, /free/i);
    // Nobody has measured it yet, so nothing is claimed.
    assert.doesNotMatch(advice.message, /best|accurate|reliable|better|catches/i);
  });

  test("is of another family than the writer, whichever way the writer is reached", () => {
    for (const writer of [entry("google", "gemini-4-carbon"), entry("openrouter", "google/gemini-helium"), entry("google", "gemini-helium", { provider: "gemini" })]) {
      const advice = recommendAuditor(writer, ready("google", "openrouter", "anthropic"));
      assert.equal(advice.reason, "other_family");
      assert.ok(!sameFamily(writer, { provider: advice.provider, service: advice.service, model: advice.model } as ModelConfig), advice.model);
    }
  });

  test("prefers what is ready, never something else than an auditor that suits, and names the variable if nothing is", () => {
    const writer = entry("anthropic", "claude-opus-5-6", { provider: "anthropic" });
    const via = recommendAuditor(writer, ready("anthropic", "openrouter"));
    assert.deepEqual([via.service, via.model], ["openrouter", "google/gemini-helium"]);
    const none = recommendAuditor(writer, ready());
    assert.deepEqual([none.service, none.reason], ["google", "default_auditor"]);
    assert.match(none.message, /GEMINI_API_KEY/);
    const only = recommendAuditor(writer, ready("anthropic"));
    assert.equal(only.service, "google", "an auditor of the writer's own family is not recommended just because its key is there");
    for (const services of [["openai"], ["mistral"], ["openai", "openrouter"], ["groq"], []]) for (const from of [writer, entry("openai", "gpt-6.2-sol"), entry("google", "gemini-helium")]) {
      const advice = recommendAuditor(from, ready(...services));
      const chosen = { provider: advice.provider, service: advice.service, model: advice.model } as ModelConfig;
      assert.equal(fitOf("auditor", chosen).fit, "yes", JSON.stringify(advice));
      // A server may answer to such a name with the name of the model behind it, and that would not count.
      assert.doesNotMatch(advice.model, /latest$|^~/);
      assert.equal(providerFor(advice.service, advice.model), advice.provider, "through the protocol that serves it best");
      assert.ok(!sameFamily(from, chosen));
    }
  });

  const agent = (service: "claude-agent" | "codex", model: string) => entry(service, model, { provider: service === "codex" ? "codex-cli" : "claude-cli" });
  const withAgents = (states: Partial<Record<string, Availability["state"]>>, ...services: string[]) => ready(...services).map((one) => ({ ...one, state: states[one.service] ?? (one.service === "codex" || one.service === "claude-agent" ? "not_installed" : one.state) }));

  test("a client with a subscription audits what the other one writes, before anybody is sent to get a key", () => {
    const [claude, gpt] = [agent("claude-agent", "claude-opus-5-6"), agent("codex", "gpt-6.2-sol")];
    for (const [writer, other, state] of [[claude, "codex", "ready"], [gpt, "claude-agent", "ready"], [claude, "codex", "not_checked"], [gpt, "claude-agent", "not_checked"]] as const) {
      const advice = recommendAuditor(writer, withAgents({ codex: "ready", "claude-agent": "ready", [other]: state }));
      assert.deepEqual([advice.service, advice.reason], [other, "other_family"], state);
      const chosen = { provider: advice.provider, service: advice.service, model: advice.model } as ModelConfig;
      assert.deepEqual([fitOf("auditor", chosen).fit, sameFamily(writer, chosen), providerFor(advice.service, advice.model)], ["yes", false, advice.provider]);
      assert.doesNotMatch(advice.message, /key|null|undefined/);
      assert.match(advice.message, /limits of your plan/);
      // That a program is there says nothing about a sign-in.
      assert.equal(/nobody has checked/.test(advice.message), state === "not_checked");
    }
  });

  test("a key that is there comes before a client, and a client that is not there is not suggested", () => {
    const writer = agent("claude-agent", "claude-opus-5-6");
    assert.equal(recommendAuditor(writer, withAgents({ codex: "ready" }, "google")).service, "google");
    assert.equal(recommendAuditor(writer, withAgents({ codex: "not_installed" })).service, "google");
    assert.equal(recommendAuditor(writer, withAgents({ codex: "not_checked", "claude-agent": "ready" }, "openai")).service, "openai");
  });

  test("is of another family than everybody who takes part", () => {
    const [claude, gpt] = [agent("claude-agent", "claude-opus-5-6"), agent("codex", "gpt-6.2-sol")];
    const found = withAgents({ codex: "ready", "claude-agent": "ready" });
    assert.equal(recommendAuditor(claude, found, [gpt]).service, "google");
    const gemini = entry("google", "gemini-helium", { provider: "gemini" });
    assert.equal(recommendAuditor(claude, found, [gemini]).service, "codex");
    assert.equal(recommendAuditor(claude, withAgents({}, "mistral"), [gemini, gpt]).service, "mistral");
  });

  test("two models of an unknown family are not called different", () => {
    assert.equal(sameFamily(entry("google", "gemini-helium"), entry("mistral", "mistral-large-latest")), false);
    assert.equal(sameFamily(entry("google", "gemini-helium"), entry("vllm", "my-finetune")), undefined);
  });
});

describe("the plain messages", () => {
  const failed = async (service: string, model: string, status: number, body: object): Promise<[ProviderFailure, ModelConfig]> => {
    await using server = await serve(json(status, body));
    const { base_url: _, ...config } = entry(service, model);
    const provider = createProvider({ ...config, service: undefined, base_url: `${server.url}/v1`, api_key_env: "K" } as unknown as ModelConfig, { env: { K: "a-key-for-tests-0123" } });
    const result = await collect(respond(provider, { system: "", messages: [{ role: "user", text: "Go" }] }, { retry: { maxRetries: 0 } }));
    assert.ok(!result.ok);
    return [result.error, entry(service, model)];
  };

  // The first group are answers of the real servers to a request without a key, read on 2026-12-23. The others are rebuilt from the error pages that the entries name.
  const cases: [service: string, status: number, body: object, expected: string | undefined][] = [
    ["mistral", 401, { detail: "Missing or unsupported credentials" }, "key_refused"],
    ["deepseek", 401, { error: { message: "Authentication Fails (governor)", type: "authentication_error", param: null, code: "authentication_error" } }, "key_refused"],
    ["xai", 401, { code: "unauthenticated:no-credentials", error: "No credentials presented." }, "key_refused"],
    ["groq", 401, { error: { message: "Invalid API Key", type: "invalid_request_error", code: "invalid_api_key" } }, "key_refused"],
    ["cerebras", 403, { detail: "Not authenticated" }, "key_refused"],
    ["moonshotai", 401, { error: { message: "Incorrect API key provided", type: "incorrect_api_key_error" } }, "key_refused"],
    ["zai", 401, { error: { code: "1001", message: "Authentication parameter not received in Header, unable to authenticate" } }, "key_refused"],
    ["scaleway", 401, { error: { code: 401, message: "missing 'Authorization' header", type: "unauthorized", param: "" } }, "key_refused"],
    ["cohere", 401, { id: "d8b9609f", message: "no api key supplied" }, "key_refused"],
    ["siliconflow", 401, { code: 30014, data: null, message: "Token is invalid." }, "key_refused"],
    ["nebius", 401, { detail: "Couldn't authenticate. Reason: token is not present" }, "key_refused"],

    ["google", 400, { error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } }, "key_refused"],
    ["deepseek", 402, { error: { message: "Insufficient Balance", type: "unknown_error", code: "invalid_request_error" } }, "no_credit"],
    ["openrouter", 402, { error: { code: 402, message: "Insufficient credits" } }, "no_credit"],
    ["openai", 429, { error: { message: "You exceeded your current quota", type: "insufficient_quota", code: "insufficient_quota" } }, "no_credit"],
    ["zai", 429, { error: { code: "1113", message: "Insufficient balance or no resource package. Please recharge." } }, "no_credit"],
    ["moonshotai", 429, { error: { message: "Account balance is insufficient", type: "exceeded_current_quota_error" } }, "no_credit"],
    ["zai", 400, { error: { code: "1211", message: "Unknown Model, please check the model code." } }, "model_unknown"],
    ["openai", 404, { error: { message: "The model `gpt-9` does not exist or you do not have access to it.", type: "invalid_request_error", code: "model_not_found" } }, "model_unknown"],
    ["openrouter", 400, { error: { code: 400, message: "gemini-9 is not a valid model ID" } }, "model_unknown"],
    ["moonshotai", 404, { error: { message: "Model not found, or this account does not have permission to access the model", type: "resource_not_found_error" } }, "model_unknown"],
    ["sambanova", 410, { error: { message: "gone", code: "model_deprecated" } }, "model_unknown"],

    // Not everything has to be told, and a guess would mislead.
    ["zai", 429, { error: { code: "1302", message: "Rate limit reached for requests" } }, undefined],
    ["openai", 400, { error: { message: "Invalid schema for response_format", type: "invalid_request_error", code: "invalid_json_schema" } }, undefined],
    ["openai", 500, { error: { message: "The model is overloaded", type: "server_error" } }, undefined],
  ];
  test("a refusal is understood, in the words of each service", async () => {
    for (const [service, status, body, expected] of cases) {
      const [failure, config] = await failed(service, "some-model", status, body);
      assert.equal(problemOf(failure, config), expected, `${service} ${status} ${JSON.stringify(failure)}`);
    }
  });

  test("each says what happened, what to do, and that nothing else was used instead", () => {
    const codes = ["key_missing", "key_refused", "no_credit", "model_unknown", "no_tools", "no_structured_output", "small_context", "unknown_model", "same_family", "address_missing", "not_running", "no_answer", "not_installed"] as const;
    for (const service of ["google", "openrouter", "ollama", "azure"]) for (const code of codes) {
      const message = tell(code, entry(service, "some-model"));
      assert.ok(message.length > 30 && message.length < 400 && /[.]$/.test(message), message);
      assert.doesNotMatch(message, /undefined|null|\[object|\$\{/, message);
    }
    assert.match(tell("key_missing", entry("mistral", "m")), /MISTRAL_API_KEY.*https:\/\/console\.mistral\.ai/);
    assert.match(tell("key_missing", entry("mistral", "m", { api_key_env: "MY_KEY" })), /MY_KEY/);
    assert.match(tell("model_unknown", entry("ollama", "qwen3:8b")), /ollama pull qwen3:8b/);
    for (const code of ["key_refused", "no_credit", "model_unknown"] as const) assert.match(tell(code, entry("google", "m")), /no other|nothing else/i, code);
    // An address of a person's own may be private.
    assert.doesNotMatch(tell("not_running", { provider: "openai-chat", model: "m", base_url: "http://secret-host.internal:9000/v1" } as ModelConfig), /secret-host/);
  });
});
