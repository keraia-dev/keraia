// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Policy, ProjectConfig, RecordedConfig, SchemaError, check } from "@keraia/schema";
import { hashJson } from "../../src/core/index.ts";
import { SettingsError, parseConfig, parsePolicy, recordedConfig, releaseRules } from "../../src/project/index.ts";
import { forAll } from "../support/random.ts";

const minimal = { project: { name: "review" } };

describe("policy", () => {
  test("defaults are those of the specification", () => {
    assert.deepEqual(parsePolicy({ schema: "keraia/policy@1" }), {
      schema: "keraia/policy@1",
      support: { allow_abstract_support: false, max_attempts_per_line: 3, same_family_auditor: "allow_marked", minicheck: { pass_at: "0.65", fail_at: "0.35" } },
      probes: { min: 10, fraction: "0.10", min_catch_rate: "0.80" },
      human: { sample_size: 30, sign_plan: false },
      release: { max_quote_chars: 300, max_quoted_chars_per_source: 2000, full_snapshot_licenses: ["CC-BY-4.0", "CC-BY-SA-4.0", "CC-BY-3.0", "CC0-1.0", "public-domain"] },
      numbers: { glossary: [] },
    });
  });

  test("a partial file changes only what it names, and lists replace lists", () => {
    const policy = parsePolicy({ schema: "keraia/policy@1", support: { minicheck: { pass_at: "0.9" } }, release: { full_snapshot_licenses: [] } });
    assert.deepEqual(policy.support, { allow_abstract_support: false, max_attempts_per_line: 3, same_family_auditor: "allow_marked", minicheck: { pass_at: "0.9", fail_at: "0.35" } });
    assert.deepEqual(policy.release.full_snapshot_licenses, []);
  });

  test("refuses unknown keys, floats, a missing schema and contradicting thresholds", () => {
    const base = { schema: "keraia/policy@1" };
    for (const bad of [{}, { schema: "keraia/policy@2" }, { ...base, release: { sign: false } }, { ...base, extra: 1 }, { ...base, probes: { fraction: 0.1 } }, { ...base, human: { sample_size: -1 } }, { ...base, support: null }, JSON.parse('{"schema":"keraia/policy@1","__proto__":{"x":1}}'), null, []]) {
      assert.throws(() => parsePolicy(bad), SchemaError, JSON.stringify(bad));
    }
    assert.throws(() => parsePolicy({ ...base, support: { minicheck: { pass_at: "0.30", fail_at: "0.35" } } }), SettingsError);
  });

  test("the hash depends on the values, not on the order in the file or on spelled-out defaults", () => {
    const a = parsePolicy({ schema: "keraia/policy@1", human: { sample_size: 30, sign_plan: false } });
    const b = parsePolicy({ human: { sign_plan: false }, schema: "keraia/policy@1" });
    assert.equal(hashJson(a), hashJson(b));
  });
});

describe("release rules: a floor the policy can only raise", () => {
  const FLOOR = { signRelease: true, signInferences: true, signDigits: true, sandbox: true, allowPending: false, metadataSupport: false, includedLabels: ["verified", "authorial", "accepted_unverified"] };

  test("property: no valid policy weakens the floor", () => forAll(500, (random) => {
    const policy = parsePolicy({
      schema: "keraia/policy@1",
      support: { allow_abstract_support: random.next() < 0.5, same_family_auditor: random.pick(["forbid", "allow_marked"]) },
      human: { sample_size: random.pick([0, 1, 5, 1000]), sign_plan: random.next() < 0.5 },
      probes: { min: random.int(0, 3), fraction: "0" },
    });
    const rules = releaseRules(policy);
    for (const [key, value] of Object.entries(FLOOR)) assert.deepEqual(rules[key as keyof typeof rules], value, key);
    assert.ok(rules.sampleSize >= 1);
    assert.ok(rules.sampleSize >= policy.human.sample_size);
    assert.equal(rules.signPlan, policy.human.sign_plan);
    assert.equal(rules.abstractSupport, policy.support.allow_abstract_support);
    assert.equal(rules.forbidSameFamilyAuditor, policy.support.same_family_auditor === "forbid");
  }));

  test("the result cannot be edited afterwards", () => {
    const rules = releaseRules(parsePolicy({ schema: "keraia/policy@1" }));
    assert.throws(() => { (rules as { sandbox: boolean }).sandbox = false; }, TypeError);
    assert.throws(() => { (rules.includedLabels as string[]).push("unverified"); }, TypeError);
  });
});

describe("configuration", () => {
  test("a project without models is valid: the kernel needs none", () => {
    const config = parseConfig(minimal);
    assert.deepEqual(config.roles, { generator: "none", extractor: "none", checker: "none", auditor: "none" });
    assert.equal(config.web.search, "none");
    assert.ok(check(ProjectConfig, config).ok);
  });

  test("roles must name a configured model", () => {
    const models = { gen: { provider: "faux", model: "m" } };
    assert.equal(parseConfig({ ...minimal, models, roles: { generator: "gen", checker: "minicheck" } }).roles.generator, "gen");
    for (const roles of [{ generator: "other" }, { generator: "minicheck" }, { extractor: "minicheck" }, { auditor: "toString" }]) assert.throws(() => parseConfig({ ...minimal, models, roles }), SettingsError);
  });

  test("a colleague is optional: nobody has to name one, and it is a model like any other", () => {
    const models = { gen: { provider: "faux", model: "m" }, other: { provider: "faux", model: "n" } };
    assert.ok(!("colleague" in parseConfig(minimal).roles));
    assert.equal(parseConfig({ ...minimal, models, roles: { generator: "gen", colleague: "other" } }).roles.colleague, "other");
    for (const colleague of ["minicheck", "third", "toString"]) assert.throws(() => parseConfig({ ...minimal, models, roles: { colleague } }), SettingsError);
  });

  test("no colleague is recorded in one way, whether the file says none or nothing", () => {
    const recorded = (roles: object) => recordedConfig(parseConfig({ ...minimal, models: { gen: { provider: "faux", model: "m" } }, roles }));
    assert.equal(hashJson(recorded({ generator: "gen", colleague: "none" })), hashJson(recorded({ generator: "gen" })));
    assert.equal(recorded({ colleague: "gen" }).roles.colleague, "gen");
  });

  test("refuses unknown keys and a broken base_url", () => {
    assert.throws(() => parseConfig({ ...minimal, sources: { contact: "x" } }), SchemaError);
    assert.throws(() => parseConfig({ ...minimal, models: { a: { provider: "openai-chat", model: "m", base_url: "not a url" } } }), SettingsError);
  });

  test("only the class of an endpoint is recorded", () => {
    const endpoint = (base_url?: string) => recordedConfig(parseConfig({ ...minimal, models: { a: { provider: "openai-chat", model: "m", ...(base_url && { base_url }) } } })).models["a"]!.endpoint;
    for (const url of ["http://127.0.0.1:8080/v1", "http://localhost:11434/v1", "http://[::1]:1/v1", "http://llm.localhost/", "unix:///tmp/llm.sock"]) assert.equal(endpoint(url), "local", url);
    for (const url of [undefined, "https://api.example.org/v1", "http://192.168.1.5:8080/v1", "https://localhost.example.org/"]) assert.equal(endpoint(url), "remote", url);
  });

  test("a service is recorded by its name, and whoever knows the services says where it runs", () => {
    const config = parseConfig({ ...minimal, models: { a: { provider: "openai-chat", service: "ollama", model: "m" } } });
    assert.deepEqual(recordedConfig(config).models["a"], { provider: "openai-chat", service: "ollama", model: "m", endpoint: "remote" });
    assert.equal(recordedConfig(config, ({ service }) => (service === "ollama" ? "local" : "remote")).models["a"]!.endpoint, "local");
  });

  test("no field marked private in the schema leaves a trace in the recorded form", () => {
    // Fills every string of the configuration with its own path, then looks for the private ones.
    const privatePaths: string[] = [];
    const fill = (schema: Record<string, unknown>, path: string): unknown => {
      if (schema["x-keraia-private"]) { privatePaths.push(path); return `secret:${path}`; }
      if (schema["type"] === "object") {
        const properties = (schema["properties"] ?? { m: Object.values(schema["patternProperties"] as object)[0] }) as Record<string, Record<string, unknown>>;
        return Object.fromEntries(Object.entries(properties).map(([key, value]) => [key, fill(value, `${path}/${key}`)]));
      }
      const options = schema["anyOf"] as { const: string }[] | undefined;
      if (options) return options[0]!.const;
      return { array: [], boolean: true, integer: 1, string: schema["pattern"] ? "1" : `public:${path}` }[schema["type"] as string];
    };
    const filled = fill(ProjectConfig, "") as { project: { language: string }; roles: object; models: { m: { base_url: string } } };
    filled.project.language = "en";
    filled.roles = { generator: "m", extractor: "m", checker: "none", auditor: "none" };
    filled.models.m.base_url = "https://secret.example.org/secret";
    assert.deepEqual(privatePaths.sort(), ["/models/m/alias", "/models/m/api_key_env", "/models/m/base_url", "/sources/contact_email", "/sources/openalex_api_key_env", "/sources/s2_api_key_env", "/sources/zotero/collection", "/web/brave_api_key_env", "/web/searxng_url"]);
    const recorded = recordedConfig(parseConfig(filled));
    assert.ok(check(RecordedConfig, recorded).ok);
    assert.ok(JSON.stringify(recorded).includes("public:/project/name"));
    assert.ok(!JSON.stringify(recorded).includes("secret"));
    assert.equal(recorded.sources.contact, true);
  });

  test("folders outside the project are recorded without their path", () => {
    const config = parseConfig({ ...minimal, sources: { library: ["library/", "sub/papers", "/Users/someone/papers", "~/papers", "../papers", "a/../../b"] } });
    assert.deepEqual(recordedConfig(config).sources.library, ["library/", "sub/papers", "external", "external", "external", "external"]);
  });
});

test("the schemas of policy and configuration are exported for tools", () => assert.ok(Policy && ProjectConfig));
