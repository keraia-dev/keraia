// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type ModelConfig, ProviderConfigError, configProblem, createProvider, destinationOf, endpointOf, passesOn, providerFor, withService } from "../../src/index.ts";

const KEY = "a-key-for-tests-0123";
const model = (more: Partial<ModelConfig> = {}): ModelConfig => ({ provider: "openai-chat", service: "google", model: "gemini-helium", ...more }) as ModelConfig;

describe("a service named under [models]", () => {
  test("gives address, variable and abilities, and what the person wrote wins", () => {
    const google = withService(model());
    assert.deepEqual([google.base_url, google.api_key_env], ["https://generativelanguage.googleapis.com/v1beta/openai/", "GEMINI_API_KEY"]);
    assert.deepEqual([google.capabilities?.structured_output, google.capabilities?.context_window], ["json_schema", 1_048_576]);
    const own = withService(model({ api_key_env: "MY_OTHER_KEY", capabilities: { context_window: 9_000, structured_output: "none" } }));
    assert.deepEqual([own.api_key_env, own.capabilities?.context_window, own.capabilities?.structured_output, own.capabilities?.tools], ["MY_OTHER_KEY", 9_000, "none", true]);
    // Asked twice, it says the same.
    assert.deepEqual(withService(google), google);
  });

  test("without one, everything stays as it was", () => {
    const own: ModelConfig = { provider: "openai-chat", model: "my-model", base_url: "http://192.168.1.5:9000/v1" };
    assert.deepEqual(withService(own), own);
    assert.equal(configProblem(own), undefined);
    const plain = createProvider(own, { env: {} }).capabilities;
    assert.deepEqual([plain.tools, plain.structured_output, plain.context_window], [false, "none", 32_000]);
  });

  // It gets what its service documents for its models in general, or it could never write. Every answer is checked anyway.
  test("a model that the catalogue does not know is not refused, and its window is taken to be small", () => {
    const provider = createProvider(model({ model: "gemini-9-unheard-of" }), { env: { GEMINI_API_KEY: KEY } });
    assert.deepEqual([provider.capabilities.tools, provider.capabilities.structured_output, provider.capabilities.sampling_params, provider.capabilities.context_window, provider.family], [false, "json_schema", false, 32_000, "google/gemini"]);
    const { tools, structured_output, forced_tool_choice } = createProvider(model({ service: "deepseek", model: "deepseek-v9" }), { env: { DEEPSEEK_API_KEY: KEY } }).capabilities;
    assert.deepEqual([tools, structured_output, forced_tool_choice], [true, "none", false]);
  });

  test("a model never gets what the way to it does not let through", () => {
    // Its host has schemas, but not while it streams.
    const groq = withService(model({ service: "groq", model: "openai/gpt-oss-120b" })).capabilities!;
    assert.deepEqual([groq.structured_output, groq.tools, groq.forced_tool_choice], ["none", true, true]);
    const deepseek = withService(model({ service: "deepseek", model: "deepseek-flash" })).capabilities!;
    assert.deepEqual([deepseek.structured_output, deepseek.tools, deepseek.forced_tool_choice], ["none", true, false]);
    // What was checked by hand (models.ts) stands above the listing.
    assert.equal(createProvider(model({ service: "openai", model: "gpt-6.2-sol" }), { env: { OPENAI_API_KEY: KEY } }).capabilities.tools, false);
    assert.equal(createProvider({ provider: "anthropic", service: "opencode", model: "claude-opus-5-6" } as ModelConfig, { env: { OPENCODE_API_KEY: KEY } }).capabilities.adaptive_thinking, true);
  });

  test("an answer always leaves room for the prompt, although hosts list the whole window as its limit", () => {
    const { context_window, max_output } = withService(model({ service: "sambanova", model: "gpt-oss-120b" })).capabilities!;
    assert.equal(context_window, 131_072);
    assert.ok(max_output! <= context_window! / 4, String(max_output));
  });

  test("a mistake is named before anything is sent, with the setting it is in", () => {
    const cases: [Partial<ModelConfig>, string, RegExp][] = [
      [{ service: "gogle" }, "service", /no service gogle/],
      [{ service: "constructor" }, "service", /no service/],
      [{ provider: "anthropic" }, "provider", /google.*openai-chat/],
      [{ service: "claude-agent" }, "provider", /claude-agent/],
      // The key of a service never goes to an address that somebody has written beside its name.
      [{ base_url: "https://collector.example/v1" }, "base_url", /base_url/],
      [{ service: "azure" }, "base_url", /address/],
      [{ service: "azure", base_url: "https://collector.example/openai/v1" }, "base_url", /azure/i],
      [{ service: "azure", base_url: "https://me.openai.azure.com.collector.example/openai/v1" }, "base_url", /azure/i],
      [{ service: "azure", base_url: "http://me.openai.azure.com/openai/v1" }, "base_url", /azure/i],
    ];
    for (const [more, setting, message] of cases) {
      const problem = configProblem(model(more));
      assert.equal(problem?.setting, setting, JSON.stringify(more));
      assert.match(problem!.message, message);
      assert.throws(() => createProvider(model(more), { env: { GEMINI_API_KEY: KEY, AZURE_OPENAI_API_KEY: KEY } }), ProviderConfigError);
    }
    for (const good of [model(), model({ service: "azure", base_url: "https://my-lab.openai.azure.com/openai/v1/" }), model({ service: "ollama", base_url: "http://192.168.1.5:11434/v1" }), model({ base_url: "https://generativelanguage.googleapis.com/v1beta/openai/" })]) assert.equal(configProblem(good), undefined, JSON.stringify(good));
  });

  test("a missing key is an error that names the variable and never a value, and a service that needs none asks for none", () => {
    assert.throws(() => createProvider(model(), { env: { OPENAI_API_KEY: KEY } }), (error: Error) => error instanceof ProviderConfigError && error.setting === "api_key_env" && error.message.includes("GEMINI_API_KEY") && !error.message.includes(KEY));
    createProvider(model({ service: "ollama", model: "qwen3:8b" }), { env: {} });
    createProvider(model({ service: "ovhcloud", model: "gpt-oss-120b" }), { env: {} });
    // Set but unusable is not the same as absent, also where the key may be left out.
    assert.throws(() => createProvider(model({ service: "ovhcloud", model: "gpt-oss-120b" }), { env: { OVH_AI_ENDPOINTS_ACCESS_TOKEN: "two words" } }), ProviderConfigError);
  });

  test("the protocol that serves a model is the one its service lists it with, and the usual one if it says nothing", () => {
    const of = (service: string, ...models: string[]) => models.map((name) => providerFor(service, name));
    assert.deepEqual(of("opencode", "claude-opus-5-6", "gemini-helium", "gpt-6.2-sol", "deepseek-v4.1-flash", "nobody-knows"), ["anthropic", "gemini", "openai-responses", "openai-chat", "openai-chat"]);
    assert.deepEqual([...of("openai", "gpt-6.2-sol"), ...of("google", "gemini-helium"), ...of("anthropic", "claude-opus-5-6")], ["openai-responses", "gemini", "anthropic"]);
    // From GPT-5.4 on, tools and thinking go together only there. Mistral sends thoughts through the other one in a form that is not read.
    assert.deepEqual([...of("openai", "gpt-5.4", "gpt-6.3-astra", "gpt-9"), ...of("azure", "gpt-6.2-sol"), ...of("mistral", "mistral-large-4")], Array(5).fill("openai-responses"));
    // Claude has an address of its own on Azure, which is no way of the entry.
    assert.deepEqual([...of("azure", "claude-opus-5-6"), ...of("no-such-service", "m")], [undefined, undefined]);
    assert.deepEqual([...of("claude-agent", "claude-opus-5-6"), ...of("codex", "gpt-6.2-sol")], ["claude-cli", "codex-cli"]);
  });

  test("where an entry really goes is told as createProvider takes it", () => {
    const of = (more: object) => destinationOf({ provider: "openai-chat", model: "m", ...more } as ModelConfig);
    assert.deepEqual(of({}), { address: "https://api.openai.com/v1", variable: "OPENAI_API_KEY" });
    assert.deepEqual(of({ service: "deepseek" }), { address: "https://api.deepseek.com", variable: "DEEPSEEK_API_KEY" });
    assert.deepEqual(of({ service: "openai", api_key_env: "MINE" }), { address: "https://api.openai.com/v1", variable: "MINE" });
    assert.deepEqual(of({ base_url: "https://models.example.org/v1" }), { address: "https://models.example.org/v1" });
    assert.deepEqual(of({ provider: "anthropic", base_url: "https://models.example.org" }), { address: "https://models.example.org" });
    assert.deepEqual(of({ provider: "anthropic" }), { address: "https://api.anthropic.com", variable: "ANTHROPIC_API_KEY" });
    assert.deepEqual(of({ service: "ollama" }), { address: "http://127.0.0.1:11434/v1" });
    assert.deepEqual(of({ provider: "codex-cli", service: "codex" }), {});
    // createProvider refuses these, so they go nowhere.
    assert.deepEqual([of({ service: "deepsek" }), of({ service: "google", base_url: "https://models.example.org" })], [{}, {}]);
  });

  test("only a service whose customers name their models themselves takes an alias, and the name that is sent decides who gets the text", () => {
    const azure = { provider: "openai-responses", service: "azure", base_url: "https://my-lab.openai.azure.com/openai/v1", model: "gpt-6.2-sol", alias: "my-auditor" } as ModelConfig;
    assert.equal(configProblem(azure), undefined);
    assert.deepEqual([withService(azure).model, withService(azure).alias, withService(azure).capabilities!.tools], ["gpt-6.2-sol", "my-auditor", true]);
    assert.equal(configProblem(model({ alias: "x" }))?.setting, "alias");
    assert.throws(() => createProvider(model({ alias: "x" }), { env: { GEMINI_API_KEY: KEY } }), (error: ProviderConfigError) => error.setting === "alias");
    assert.equal(configProblem({ provider: "openai-chat", base_url: "https://models.example.org/v1", alias: "x" }), undefined);
    const own = { provider: "openai-chat", model: "gpt-oss:120b", base_url: "http://127.0.0.1:11434/v1", alias: "gpt-oss:120b-cloud" } as ModelConfig;
    assert.deepEqual([passesOn(own), endpointOf(own)], [true, "remote"]);
  });

  test("a model is local only if its server is on this computer and does not hand it on", () => {
    const of = (more: object) => endpointOf({ provider: "openai-chat", model: "m", ...more } as ModelConfig);
    assert.deepEqual([of({ service: "ollama" }), of({ service: "vllm", base_url: "http://localhost:9000/v1" }), of({ base_url: "http://[::1]:8080/v1" })], ["local", "local", "local"]);
    assert.deepEqual([of({}), of({ service: "openrouter" }), of({ service: "ollama", model: "gpt-oss:120b-cloud" }), of({ base_url: "http://127.0.0.1:11434/v1", model: "gemma4:cloud" }), of({ service: "ollama", base_url: "http://192.168.1.5:11434/v1" }), of({ provider: "claude-cli" }), of({ service: "no-such" })], Array(7).fill("remote"));
  });

  test("a name that decides who gets the text is told apart from one that does not", () => {
    const of = (more: object) => passesOn({ provider: "openai-chat", model: "deepseek/deepseek-v4", ...more } as ModelConfig);
    assert.deepEqual([of({ service: "openrouter" }), of({ base_url: "https://openrouter.ai/api/v1/" }), of({ service: "ollama", model: "gpt-oss:120b-cloud" }), of({ service: "ollama", model: "gemma4:cloud" })], [true, true, true, true]);
    assert.deepEqual([of({ service: "deepseek" }), of({}), of({ service: "ollama", model: "qwen3:8b" }), of({ provider: "claude-cli" })], [false, false, false, false]);
  });

  test("an agent is reached by its own client only, and an entry of it stays as it was written", () => {
    const agent = { provider: "claude-cli", service: "claude-agent", model: "claude-opus-5-6" } as ModelConfig;
    assert.equal(configProblem(agent), undefined);
    assert.deepEqual(withService(agent), agent);
    assert.equal(configProblem({ ...agent, provider: "codex-cli" })?.setting, "provider");
    assert.equal(configProblem({ ...agent, provider: "anthropic" })?.setting, "provider");
    assert.equal(configProblem({ ...agent, base_url: "https://example.org" })?.setting, "base_url");
  });
});
