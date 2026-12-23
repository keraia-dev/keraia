# Choosing the models

Keraia needs a model for each of four roles. You choose them, each on its own, and in any combination:

| Role | What it does | What the model needs |
|---|---|---|
| `generator` | writes the text and calls the tools | tools, or answers held to a schema |
| `extractor` | picks the passages of a source that matter for the question | answers of a given shape |
| `checker` | tells the writer, while it works, whether a passage supports a sentence | answers of a given shape |
| `auditor` | judges after the writing whether each paraphrase follows from its source | answers of a given shape, and another family than the writer |

A fifth role is optional. The `colleague` is a second model that the writer can ask for sources, for a second look at a passage, or for evidence against a sentence. It needs what the writer needs. Without the line `colleague = …` nobody is asked. See [Two agents together](#two-agents-together).

There are three ways to reach a model. Keraia prefers none of them, and you can use a different one for every role.

1. **An agent you already use**, such as Claude Agent or Codex, through the software of its vendor and your own sign-in.
2. **A key** for one of the providers below. Keraia reads it from an environment variable. It is never written into a file, a log or the record of your project.
3. **A model on your own computer**, through Ollama, LM Studio, llama.cpp or vLLM. Your text then stays with you, unless you pick one of the models that Ollama runs in its cloud (their names end in `cloud`).

The writing model never decides how a sentence is labelled. Quotations and numbers are checked by Keraia's own code, which is the same for every model. Whether a paraphrase is supported is the verdict of the auditor, so that choice matters most. Keraia mixes sentences with planted errors into every audit and shows how many the auditor caught.

**Nothing switches by itself.** If a key is refused, the credit is used up or a model does not exist, the work stops and Keraia tells you. It never takes another model, another account or a paid key instead.

## Writing it down

The choice is in `keraia.toml`. An entry under `[models]` names the provider (`service`), the protocol it speaks (`provider`) and the model:

```toml
[models.writer]
service = "anthropic"
provider = "anthropic"
model = "claude-opus-5-6"

[models.second-reader]
service = "google"
provider = "gemini"
model = "gemini-helium"

[roles]
generator = "writer"
extractor = "writer"
checker = "writer"
auditor = "second-reader"
```

With `service`, Keraia knows the address, the name of the variable for the key, what the model can do and how this provider differs from the protocol. Set `api_key_env` if your key is in a variable of another name.

### A server that is not listed

It works without an entry, as long as it speaks one of the protocols. Leave `service` out and say what the model can do. Without `capabilities`, Keraia assumes very little: no tools, no schema, a window of 32,000 tokens.

```toml
[models.ours]
provider = "openai-chat"
base_url = "https://models.example.org/v1"
api_key_env = "OUR_MODELS_KEY"
model = "our-model"
capabilities = { structured_output = "json_schema", context_window = 128000, max_output = 16000 }
```

If the server knows the model under a name of your own, such as a deployment or an inference profile, write the real name as `model` and yours as `alias`. Keraia sends the alias and compares the answer with the real name. The alias stays out of the record of your project.

### A model that is not listed

New models appear every week, and our list is a copy from a certain day. A model that it does not know is not refused. Keraia uses what the provider offers for its models in general and assumes a small window. Set `capabilities` if you know better.

## Which auditor

The default is Gemini Helium by Google. Its price is low, and it is of another family than most writers, so the two are less likely to make the same mistake. How many mistakes it finds has not been measured yet. If your writer is a Gemini model, choose an auditor of another family. Keraia suggests one and changes nothing by itself.

Reach it with `provider = "gemini"`. Google stores the requests of newer paid projects for up to 55 days unless told otherwise. Through `gemini` Keraia forbids that in every request; the other address (`openai-chat`) does not let it.

An answer counts as the auditor's only if it comes from the model you chose. Gateways can pass a request on to another model. The record of your project names the model that answered, as far as the answer says so.

**Do not use Google's free plan for unpublished text.** What you send there is used to improve Google's products, and people may read it. In the EEA, Switzerland and the UK the terms for paid use apply to it as well.

## Providers with a key

"Documentation only" means that we read on that day what the provider accepts and returns, and test Keraia against a stand-in built from it. We had no key, so we have not sent these providers a request. The exception is OVHcloud, which can be used without one: it answered a single request of ours as documented. If a provider behaves differently, please report it.

<!-- services -->

| Provider | `service` | `provider` | Variable of the key | Models listed | Our entry rests on |
| --- | --- | --- | --- | --- | --- |
| Anthropic | `anthropic` | `anthropic` | [`ANTHROPIC_API_KEY`](https://platform.claude.com/keys/api-keys) | 16 | [documentation only](https://platform.claude.com/docs/en/api/messages), 2026-12-23 |
| OpenAI | `openai` | `openai-responses`, `openai-chat` | [`OPENAI_API_KEY`](https://platform.openai.com/api-keys) | 29 | [documentation only](https://platform.openai.com/docs/api-reference/responses), 2026-12-23 |
| Azure OpenAI | `azure` | `openai-responses`, `openai-chat` | [`AZURE_OPENAI_API_KEY`](https://portal.azure.com) | 94 | [documentation only](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/api-version-lifecycle), 2026-12-23 |
| Google Gemini | `google` | `gemini`, `openai-chat` | [`GEMINI_API_KEY`](https://aistudio.google.com/api-keys) | 27 | [documentation only](https://ai.google.dev/api/generate-content), 2026-12-23 |
| Mistral | `mistral` | `openai-responses`, `openai-chat` | [`MISTRAL_API_KEY`](https://console.mistral.ai/api-keys) | 19 | [documentation only](https://docs.mistral.ai/openapi.yaml), 2026-12-23 |
| DeepSeek | `deepseek` | `openai-chat` | [`DEEPSEEK_API_KEY`](https://platform.deepseek.com/api_keys) | 2 | [documentation only](https://api-docs.deepseek.com/api/create-chat-completion), 2026-12-23 |
| xAI Grok | `xai` | `openai-chat` | [`XAI_API_KEY`](https://console.x.ai) | 7 | [documentation only](https://docs.grok.com/developers/rest-api-reference/inference/chat-completions), 2026-12-23 |
| Moonshot Kimi | `moonshotai` | `openai-chat` | [`MOONSHOT_API_KEY`](https://platform.kimi.ai/console/api-keys) | 3 | [documentation only](https://platform.kimi.ai/docs/api/chat), 2026-12-23 |
| Z.ai GLM | `zai` | `openai-chat` | [`ZAI_API_KEY`](https://z.ai/manage-apikey/apikey-list) | 21 | [documentation only](https://docs.z.ai/api-reference/llm/chat-completion), 2026-12-23 |
| Alibaba Model Studio (Qwen) | `alibaba` | `openai-chat` | [`DASHSCOPE_API_KEY`](https://modelstudio.console.alibabacloud.com) | 37 | [documentation only](https://www.alibabacloud.com/help/en/model-studio/qwen-api-via-openai-chat-completions), 2026-12-23 |
| Cohere | `cohere` | `openai-chat` | [`COHERE_API_KEY`](https://dashboard.cohere.com/api-keys) | 19 | [documentation only](https://docs.cohere.com/docs/compatibility-api), 2026-12-23 |
| MiniMax | `minimax` | `anthropic` | [`MINIMAX_API_KEY`](https://platform.minimax.io/console/keys) | 5 | [documentation only](https://platform.minimax.io/docs/api-reference/text-anthropic-api), 2026-12-23 |
| Groq | `groq` | `openai-chat` | [`GROQ_API_KEY`](https://console.groq.com/keys) | 9 | [documentation only](https://console.groq.com/docs/api-reference), 2026-12-23 |
| Cerebras | `cerebras` | `openai-chat` | [`CEREBRAS_API_KEY`](https://cloud.cerebras.ai) | 3 | [documentation only](https://inference-docs.cerebras.ai/api-reference/chat-completions), 2026-12-23 |
| Together AI | `togetherai` | `openai-chat` | [`TOGETHER_API_KEY`](https://api.together.ai/settings/api-keys) | 22 | [documentation only](https://docs.together.ai/reference/chat-completions), 2026-12-23 |
| Fireworks AI | `fireworks-ai` | `openai-chat` | [`FIREWORKS_API_KEY`](https://app.fireworks.ai/settings/users/api-keys) | 73 | [documentation only](https://docs.fireworks.ai/api-reference/post-chatcompletions), 2026-12-23 |
| DeepInfra | `deepinfra` | `openai-chat` | [`DEEPINFRA_API_KEY`](https://deepinfra.com/dash/keys) | 79 | [documentation only](https://docs.deepinfra.com/chat/overview), 2026-12-23 |
| SambaNova | `sambanova` | `openai-chat` | [`SAMBANOVA_API_KEY`](https://cloud.sambanova.ai/apis) | 4 | [documentation only](https://docs.sambanova.ai/docs/en/features/function-calling), 2026-12-23 |
| NVIDIA API Catalog | `nvidia` | `openai-chat` | [`NVIDIA_API_KEY`](https://build.nvidia.com/settings/api-keys) | 16 | [documentation only](https://docs.api.nvidia.com/nim/reference/llm-apis), 2026-12-23 |
| Scaleway | `scaleway` | `openai-chat` | [`SCW_SECRET_KEY`](https://console.scaleway.com/iam/api-keys) | 14 | [documentation only](https://github.com/scaleway/docs-content/blob/main/pages/generative-apis/api-cli/using-chat-api.mdx), 2026-12-23 |
| OVHcloud AI Endpoints | `ovhcloud` | `openai-chat` | [`OVH_AI_ENDPOINTS_ACCESS_TOKEN`](https://endpoints.ai.cloud.ovh.net) (optional) | 19 | [one request of ours, and documentation](https://oai.endpoints.kepler.ai.cloud.ovh.net/openapi.json), 2026-12-23 |
| Nebius Token Factory | `nebius` | `openai-chat` | [`NEBIUS_API_KEY`](https://tokenfactory.nebius.com) | 24 | [documentation only](https://docs.tokenfactory.nebius.com/api-reference/inference/create-chat-completion), 2026-12-23 |
| Novita AI | `novita-ai` | `openai-chat` | [`NOVITA_API_KEY`](https://novita.ai/settings/key-management) | 75 | [documentation only](https://novita.ai/docs/api-reference/model-apis-llm-create-chat-completion), 2026-12-23 |
| SiliconFlow | `siliconflow` | `openai-chat` | [`SILICONFLOW_API_KEY`](https://cloud.siliconflow.com/account/ak) | 54 | [documentation only](https://docs.siliconflow.com/en/api-reference/chat-completions/chat-completions), 2026-12-23 |
| Ollama Cloud | `ollama-cloud` | `openai-chat` | [`OLLAMA_API_KEY`](https://ollama.com/settings/keys) | 31 | [documentation only](https://docs.ollama.com/api/openai-compatibility), 2026-12-23 |
| OpenRouter | `openrouter` | `openai-chat` | [`OPENROUTER_API_KEY`](https://openrouter.ai/settings/keys) | 358 | [documentation only](https://openrouter.ai/openapi.yaml), 2026-12-23 |
| OpenCode Zen | `opencode` | `openai-chat`, `openai-responses`, `anthropic`, `gemini` | [`OPENCODE_API_KEY`](https://opencode.ai/auth) | 95 | [documentation only](https://opencode.ai/docs/zen), 2026-12-23 |
| Hugging Face Inference Providers | `huggingface` | `openai-chat` | [`HF_TOKEN`](https://huggingface.co/settings/tokens) | 111 | [documentation only](https://huggingface.co/docs/inference-providers/tasks/chat-completion), 2026-12-23 |
| Vercel AI Gateway | `vercel` | `openai-chat` | [`AI_GATEWAY_API_KEY`](https://vercel.com/docs/ai-gateway/authentication-and-byok) | 298 | [documentation only](https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-chat-completions), 2026-12-23 |

<!-- /services -->

`provider` lists the protocols we can use there; the first is the usual one. "Models listed" is how many text models our copy of [models.dev](https://models.dev) has for the provider. Keraia itself never contacts models.dev.

### Good to know

<!-- notes -->

- **Azure OpenAI.** `model` is the name of the model, and `alias` that of your deployment, if it has another one. If its answers name only the deployment, an auditor there is refused: write the name of the deployment as `model` then, and its `family`.
- **Google Gemini.** Use `gemini`. The address for `openai-chat` refuses the field that forbids storing.
- **Mistral.** Use `openai-responses`. Through `openai-chat` a model that thinks, such as Mistral Large 4, answers in a form that we do not read, and every answer ends as malformed.
- **Alibaba Model Studio (Qwen).** The address is the international one. A model that cannot follow a schema answers all the same, so the shape of its answers is only as good as our own check.
- **Cerebras.** A schema may hold 5,000 characters of names and listed values.
- **OVHcloud AI Endpoints.** Works without a key, with two requests per minute for each address and model.
- **SiliconFlow.** Cannot write: its documentation shows neither a choice of tools nor a schema for the answer. Declare `capabilities` under [models] if your model has them.
- **OpenRouter.** A model whose name ends in `:free`, begins with `~` or stands for a choice, such as `openrouter/auto`, may be answered by another model. The ledger names the one that did, and it does not count as the auditor you chose.
- **OpenCode Zen.** Each model is served by one protocol only: GPT and Grok by `openai-responses`, Claude by `anthropic`, Gemini by `gemini`, most others by `openai-chat`.
- **Hugging Face Inference Providers.** It chooses the host and moves to another one after an error. Add the host to the name to prevent that, as in `openai/gpt-oss-120b:groq`.
- **Vercel AI Gateway.** It may use another host for the same model. It uses another model only if a request names one, and ours never do.
- **Ollama.** Some models in its list run in Ollama's cloud. They are marked `elsewhere`.

<!-- /notes -->

## Agents

Keraia can work through the client of a vendor that is installed on your computer and signed in to your account there. The client brings the model and the sign-in. Which tools exist, what the model reads and what is recorded stays with Keraia.

| | Claude Agent | Codex |
|---|---|---|
| Entry | `service = "claude-agent"`, `provider = "claude-cli"` | `service = "codex"`, `provider = "codex-cli"` |
| Program | [Claude Code](https://code.claude.com/docs/en/setup), `claude` | [Codex](https://learn.chatgpt.com/docs), `codex` |
| Sign in, in your terminal | `claude auth login` | `codex login` |
| Whose limits | Your Claude plan, the same limits as your chats | The Codex allowance of your ChatGPT plan |

**What you need.** The program on your `PATH`, a sign-in, and **macOS**. Keraia starts a client only inside a sandbox of the system, and ours exists for macOS only. On Linux use a key or a local model. They cooperate in the same way.

**You sign in, Keraia does not.** It prints the command and never runs it. It opens no login file and no keychain, reads no variable that holds a sign-in token, and passes none on. An API key in your environment does not reach the client either: it would turn your plan into paid use without a word.

**Before the first use** press the key that checks the client in the settings. Keraia starts it for 15 seconds at most, without a prompt, and says whether it is ready and what it pays with. It also rehearses each version of the client once against this computer, to see that nothing but Keraia's own text gets into a request. If something would, such as a global `AGENTS.md` for Codex or the settings of an organisation, nothing is sent and the message says why.

**What goes where.** Everything the role reads goes to the vendor of the client, as with a key. Two things come on top:

- Claude Code sends the e-mail address of your account to Anthropic with each request. Keraia removes it from every answer and keeps it nowhere.
- The tools of the client itself (its shell, its editor, its web search) are switched off and never run. The model gets the tools of Keraia, and each call goes through Keraia's own checks.

**When the plan is used up,** the work stops and says until when. If you have switched on paid credits with the vendor, the client may go on with them. Keraia sees that only from an answer. It uses that answer, sends nothing more, and waits until you have checked the client again and seen what it costs. Another model takes over only if you give the work to it.

**The rules of the vendors**, in our words, read on 2026-12-23. OpenAI lets local and open-source programs work through the Codex app-server. Anthropic wants to approve programs, also those built on its Agent SDK, that offer sign-in with a Claude account or the limits of a subscription. Whether that covers a local program that starts your own signed-in client is not settled, and we have no approval. In the worst case Anthropic can close your account. An API key raises no such question. Sources: [OpenAI](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server), [Anthropic](https://code.claude.com/docs/en/legal-and-compliance).

### Two agents together

```toml
[roles]
generator = "claude"
colleague = "codex"
auditor = "gemini"
```

The writer can ask the colleague up to six times in one turn. The colleague can search and read the same sources, and nothing else: it cannot write, submit, ask you anything or ask somebody else. Any two models can work together this way, also two with keys, or one on your own computer.

- **What crosses.** The question goes to the vendor of the colleague, with the passages and the sentence it is about. The answer goes to the vendor of the writer. You agree to both when you choose the models.
- **What it proves.** Nothing. A passage that the colleague found can be cited, because Keraia has shown the writer that passage. The words of the colleague cannot. If both models agree, no label changes, and Keraia does not count it.
- **What it costs.** A row of its own in the usage. Each step of the colleague also counts as a step of the writer.
- **Who can audit.** The auditor should be of another family than both. Claude and GPT working together leave Gemini, which Keraia suggests. If the auditor is of the family of either, the audit is marked and you have to accept that before a release, or `same_family_auditor = "forbid"` rules it out.

You can open every conversation, write into it and stop it. If you stop the writer, both stop.

## Models on your computer

Keraia looks for these servers at their usual addresses. It never starts one and never downloads a model.

<!-- local -->

| Server | `service` | Usual address | Our entry rests on |
| --- | --- | --- | --- |
| Ollama | `ollama` | `http://127.0.0.1:11434/v1` | our own requests to Ollama 0.40.10, 2026-12-23 |
| LM Studio | `lmstudio` | `http://127.0.0.1:1234/v1` | [documentation only](https://lmstudio.ai/docs/developer/openai-compat/chat-completions), 2026-12-23 |
| llama.cpp | `llamacpp` | `http://127.0.0.1:8080/v1` | our own requests to llama-server 1.0.0 (12359), 2026-12-23 |
| vLLM | `vllm` | `http://127.0.0.1:8000/v1` | [documentation only](https://docs.vllm.ai/en/latest/serving/online_serving/openai_compatible_server/), 2026-12-23 |

<!-- /local -->

If yours listens elsewhere, add `base_url` to the entry. If your model was made to call tools, say so with `capabilities = { tools = true }`; Ollama shows it as `tools` in `ollama show <model>`. Otherwise Keraia asks for calls as text of a given shape, which any model can follow that the server holds to a schema, but which suits some less: in our test with Ollama a very small model called the tool when it was offered natively, and answered without it the other way. Small models often write poor text and miss errors. As a writer such a model costs you time, because fewer of its sentences pass the checks. As an auditor it may let errors through: look at the share of planted errors it caught. Give the server a window that holds your sources: Ollama's is small unless you raise `OLLAMA_CONTEXT_LENGTH`, and it cuts a longer prompt without saying so. Keraia notices that from the token count and stops.

## What happens to your text

Everything a role reads goes to its provider: your draft, passages from your sources, and your instructions. This is what the providers say about it, in our words, read on the day of the entry above. Their own terms decide, and they change.

<!-- terms -->

| Provider | Plan | Used for training | Read by people | In short |
| --- | --- | --- | --- | --- |
| Anthropic | all | only if you allow it | not stated | Not used for training unless you allow it or send feedback. [Source](https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training) |
| OpenAI | all | only if you allow it | not stated | Not used for training unless you opt in. Kept for up to 30 days to detect abuse. [Source](https://developers.openai.com/api/docs/guides/your-data) |
| Azure OpenAI | all | no | yes | Not used to train foundation models and not available to OpenAI. Staff may look at what the abuse monitoring flags. [Source](https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/data-privacy) |
| Google Gemini | free | yes | yes | Google uses what you send to improve its products, and people may read it. Do not send unpublished or confidential text. In the EEA, Switzerland and the UK the terms for paid use apply to unpaid use as well. [Source](https://aistudio.google.com/docs/terms) |
| Google Gemini | paid | no | not stated | Not used to improve products, but logged for a limited time to detect abuse. Projects created on or after 26 October 2026 also store requests and answers for up to 55 days, unless the owner switches that off in AI Studio. Through `gemini` every request of ours forbids it. Through `openai-chat` a request cannot. [Source](https://aistudio.google.com/docs/logs-policy) |
| Mistral | free | yes | not stated | Mistral may train on input and output in Free mode. You can opt out. [Source](https://help.mistral.ai/en/articles/347617-do-you-use-my-user-data-to-train-your-artificial-intelligence-models) |
| Mistral | paid | yes, unless you object | not stated | With pay-as-you-go you can opt out at any time. [Source](https://help.mistral.ai/en/articles/347617-do-you-use-my-user-data-to-train-your-artificial-intelligence-models) |
| DeepSeek | all | yes, unless you object | not stated | The privacy policy allows training on what you send, with a right to opt out, and names China as the place of storage. The terms of the API do not mention training. [Source](https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html) |
| xAI Grok | all | only if you allow it | not stated | Never used for training without your explicit permission. Kept for 30 days. [Source](https://docs.grok.com/developers/faq/security) |
| Moonshot Kimi | all | yes | not stated | Content may be used to improve the services unless another agreement was made in writing. [Source](https://platform.kimi.ai/docs/agreement/modeluse) |
| Z.ai GLM | all | no | not stated | No training on content, except as far as needed to prevent abuse. [Source](https://docs.z.ai/legal-agreement/privacy-policy) |
| Alibaba Model Studio (Qwen) | all | only if you allow it | not stated | Not used for training without your consent. Kept for no more than 30 days. [Source](https://www.alibabacloud.com/help/en/model-studio/data-retention-policy) |
| Cohere | paid | yes, unless you object | not stated | You can switch training off in the dashboard. Deleted after 30 days. [Source](https://cohere.com/enterprise-data-commitments) |
| Cohere | free | not clear to us | not stated | The commitments for paying customers do not cover trial keys. [Source](https://cohere.com/enterprise-data-commitments) |
| MiniMax | all | not clear to us | not stated | No statement of MiniMax about the API was found. [Source](https://platform.minimax.io/docs/guides/privacy-policy) |
| Groq | all | not clear to us | not stated | By default inputs and outputs are not kept, except to look into failures and abuse; you can switch that off as well. Training is not mentioned. [Source](https://console.groq.com/docs/your-data) |
| Cerebras | all | not clear to us | not stated | Cerebras says that it does not retain inputs and outputs. [Source](https://www.cerebras.ai/privacy-policy) |
| Together AI | all | only if you allow it | not stated | Not used for training unless you opt in. New organizations start with storage switched off. [Source](https://docs.together.ai/docs/administration/privacy) |
| Fireworks AI | all | not clear to us | not stated | Prompts and answers of open models are neither logged nor stored unless you opt in. [Source](https://docs.fireworks.ai/guides/security_compliance/data_handling) |
| DeepInfra | all | no | not stated | Neither stored nor used for training. For models of Google and Anthropic the terms of those vendors apply. [Source](https://docs.deepinfra.com/account/data-privacy) |
| SambaNova | all | not clear to us | not stated | No binding statement about the API was found. [Source](https://sambanova.ai/privacy-policy) |
| NVIDIA API Catalog | free | yes | not stated | A trial service. Its terms forbid confidential content and allow NVIDIA to use content to improve its products, AI models included. [Source](https://assets.ngc.nvidia.com/products/api-catalog/legal/NVIDIA%20API%20Trial%20Terms%20of%20Service.pdf) |
| Scaleway | all | no | no | Inputs and outputs are neither stored nor read, except while a batch runs. Processed in France. [Source](https://www.scaleway.com/en/docs/generative-apis/reference-content/data-privacy/) |
| OVHcloud AI Endpoints | all | no | not stated | Not used for training. Only what billing needs is kept. [Source](https://www.ovhcloud.com/en/public-cloud/ai-endpoints) |
| Nebius Token Factory | all | no | not stated | Not used for training. Kept in Finland to speed up answers unless you switch on Zero Data Retention. [Source](https://docs.tokenfactory.nebius.com/legal/legal-quick-guide) |
| Novita AI | all | not clear to us | not stated | No statement of Novita about the API was found. [Source](https://novita.ai/docs/llms.txt) |
| SiliconFlow | all | not clear to us | not stated | The privacy policy does not mention what is sent to the API. [Source](https://docs.siliconflow.com/en/legals/privacy-policy) |
| Ollama Cloud | all | no | not stated | Processed to answer you, neither stored nor used for training. [Source](https://docs.ollama.com/cloud) |
| OpenRouter | all | only if you allow it | not stated | OpenRouter itself stores nothing unless you opt in. The host that answers has terms of its own; your privacy settings decide whether hosts that train on prompts may be used, separately for paid and free models. [Source](https://openrouter.ai/docs/guides/privacy/provider-logging) |
| OpenCode Zen | paid | no | not stated | Its hosts keep nothing and do not train, with exceptions: OpenAI, Anthropic and xAI keep requests for 30 days, Google for up to 55. [Source](https://opencode.ai/docs/zen) |
| OpenCode Zen | free | yes | yes | Several free models use what you send to improve the model, and some are for trial use only. They also require OpenCode itself. [Source](https://opencode.ai/docs/zen) |
| Hugging Face Inference Providers | all | not clear to us | not stated | Hugging Face stores neither requests nor answers. The host that answers has terms of its own. [Source](https://huggingface.co/docs/inference-providers/security) |
| Vercel AI Gateway | all | not clear to us | not stated | The host that answers has terms of its own. Zero data retention and a ban on training can be switched on for a paid team. [Source](https://vercel.com/docs/ai-gateway/security-and-compliance/zdr) |

<!-- /terms -->

A gateway passes your text on to a host, and that host has terms of its own.

## Prices

In USD per million tokens, as the providers' own pages gave them on that day, without discounts for cached or batched requests and without surcharges for long prompts.

<!-- prices -->

| Model | Input | Output | Source |
| --- | --- | --- | --- |
| `gemini-helium` | $1.5 | $7.5 | [price page](https://aistudio.google.com/docs/pricing), 2026-12-23 |
| `claude-opus-5-6` | $4 | $20 | [price page](https://platform.claude.com/docs/en/about-claude/pricing), 2026-12-23 |
| `claude-sonnet-5-6` | $2 | $10 | [price page](https://platform.claude.com/docs/en/about-claude/pricing), 2026-12-23 |
| `gpt-6.2-sol` | $2 | $10 | [price page](https://developers.openai.com/api/docs/pricing), 2026-12-23 |
| `gpt-6-luna` | $0.1 | $0.5 | [price page](https://developers.openai.com/api/docs/pricing), 2026-12-23 |

<!-- /prices -->

Keraia counts tokens, and it counts costs if an entry has a `price`. For the others see the page of the provider.

## When something goes wrong

| Message | What to do |
|---|---|
| The key is missing | Set the variable it names, in the environment that starts Keraia, and start it again. |
| The key was not accepted | Check that it is complete, has not expired and may use this model. |
| The credit is used up | Add credit at the provider, or choose another model. |
| The model is unknown | Compare the name with the provider's list. For Ollama: `ollama pull <model>`. |
| The model cannot write here | It can neither call tools nor hold to a schema. Choose another one, or declare its `capabilities` if this is wrong. |
| Nothing holds the model to the shape of an answer | You can use it. More of its answers will be thrown away. |
| The server does not answer | Start it, or correct `base_url`. |
