# Laws of the model providers

Each law names the test that proves it. A test in `tools/architecture.test.ts` checks that every test named here exists.

## Attempts

| Law | Test |
|---|---|
| A1. An attempt never throws and ends with exactly one `stop`, whatever the provider does. | `test/stream.test.ts`: "ends with exactly one stop, the last event, however the response ends" |
| A2. A response that breaks off is an error, never a short answer, at whatever byte it breaks. | `test/wire.test.ts`: "cut off at any byte is an error that can be retried, or the whole answer" |
| A3. How the network cuts a response into pieces changes nothing. | `test/wire.test.ts`: "split at any byte is read as the same answer" |
| A4. A stream whose events contradict each other is malformed, never half an answer. | `test/anthropic.test.ts`: "events that contradict each other are malformed, never half an answer" |
| A5. What a model cannot do, or what cannot fit into its window, is refused before anything is sent. | `test/stream.test.ts`: "a request the model cannot serve is refused before anything is sent" |
| A6. An answer to a prompt that the server has cut is an error, whatever it says. | `test/openai-chat.test.ts`: "an answer to a prompt that the server has cut is an error, whatever it says" |
| A7. That a prompt was cut is never claimed of a whole one: the prompt counts as no longer than any common tokenizer makes it. | `test/lower.test.ts`: "a prompt is never estimated larger than any tokenizer makes it, and not much smaller for English and LaTeX" |
| A8. A turn goes back into the history with everything its server needs back, such as signatures. | `test/openai-chat.test.ts`: "what a server needs back goes back with the turn" |

## Tool calls

| Law | Test |
|---|---|
| T1. A tool call is delivered only from a complete response that ended in order to call tools, and only if its arguments are complete JSON. | `test/stream.test.ts`: "a call is delivered only from a complete response that ended to call tools" |
| T2. A call of a tool when none was offered is malformed output. | `test/stream.test.ts`: "a call of a tool that nobody offered is no answer" |
| T3. A response that ended in order to call a tool and holds no call is malformed output. | `test/stream.test.ts`: "a response that ended to call a tool and holds no call is no answer either" |
| T4. Calls are put together however a server numbers their parts: none is lost, mixed with another or delivered twice, and each has an ID of its own. | `test/openai-chat.test.ts`: "calls are put together however a server numbers their parts" |
| T5. Tool calls inside a structured answer follow the same rules as native ones. | `test/lower.test.ts`: "an answer without calls ends the turn, a broken one is malformed, a cut one brings no calls" |
| T6. A turn with a broken call does not spoil the history. | `test/openai-chat.test.ts`: "a turn with a broken call can go back into the history" |

## Time

| Law | Test |
|---|---|
| Z1. Silence ends an attempt. Signs of life without an answer, such as pings, prolong it, but not for ever. | `test/anthropic.test.ts`: "pings keep a stream alive while the model thinks, silence does not" |
| Z2. No limit of an SDK comes before ours. | `test/anthropic.test.ts`: "no limit of the SDK comes before ours" |
| Z3. A response that is far longer than the output limit allows is broken off. | `test/openai-chat.test.ts`: "a response that never ends is broken off" |
| Z4. A cancelled request sends nothing more. | `test/stream.test.ts`: "a request cancelled beforehand is never sent" |
| Z5. A running attempt stops at once when it is cancelled, at any point, and its connection is closed, so that the provider stops as well. | `test/anthropic.test.ts`: "cancelling at any point stops the answer there and closes the connection" |
| Z6. That holds while the consumer is busy with an event, too. | `test/stream.test.ts`: "a stream cancelled while the consumer is busy with an event stops at once as well" |
| Z7. The end of an attempt is reported before the provider tidies up. | `test/stream.test.ts`: "the end of an attempt is reported before its provider has tidied up" |

## Who answered

| Law | Test |
|---|---|
| M1. The answering model is the one the response names. If it names none, it is `unknown`, never the configured one. | `test/stream.test.ts`: "the answering model comes from the response, and is unknown when the response is silent" |
| M2. If a response names two models, it is `unknown` as well. | `test/openai-chat.test.ts`: "an answer under two names is from an unknown model" |
| M3. The family follows from the name of the answering model. | `test/models.test.ts`: "a name shows its family, and a name that shows none or several gives unknown" |
| M4. It never follows from the directory of a model file. | `test/models.test.ts`: "a file shows its family by its own name, not by the directories it lies in" |
| M5. A family from the configuration counts only for a model whose name shows none, and is marked as declared. | `test/models.test.ts`: "the configured family counts only where the answering model is the configured one and its name shows none" |
| M6. The same model is the requested name or a dated snapshot of it, nothing else. | `test/models.test.ts`: "the same model is the requested name or a dated snapshot of it, nothing else" |
| M7. A model that nobody described gets no capability. | `test/models.test.ts`: "an undescribed model gets nothing it did not declare" |
| M8. A model has only the capabilities that the way to it lets through. | `test/models.test.ts`: "belong to the way a model is reached as well" |

## Retries and usage

| Law | Test |
|---|---|
| R1. Rate limits, server, transport and timeout errors are retried at most four times. | `test/stream.test.ts`: "transport errors, rate limits and server errors are retried at most four times" |
| R2. Nothing else is retried. | `test/stream.test.ts`: "authorization, quota, policy, bad requests and isolation failures are not retried" |
| R3. Every attempt is announced before it is sent and closed by its own `stop`, so that the ledger can hold all of them. | `test/stream.test.ts`: "every attempt is announced before it is sent and closed by its own stop" |
| R4. Nothing of a failed attempt gets into the response, but its tokens are counted. | `test/stream.test.ts`: "nothing of a failed attempt gets into the response, but its tokens are counted" |
| R5. A pause is never shorter than the provider asked. | `test/stream.test.ts`: "property: the pause grows, has jitter, and is never shorter than the provider asked" |
| R6. Usage that nobody reported is absent, not zero. | `test/stream.test.ts`: "usage nobody reported is absent, not zero" |
| R7. So is a report that cannot be true or that the ledger could not hold, and the answer is not lost with it. | `test/stream.test.ts`: "a usage report that is no report is absent as well" |
| R8. Tokens that a server counts only in its total count as written by the model. | `test/openai-chat.test.ts`: "tokens that only the total counts were written by the model" |

## Role calls

| Law | Test |
|---|---|
| C1. A role gives a value only when the whole answer matches the whole schema. | `test/role.test.ts`: "gives a value only when the whole answer matches the whole schema" |
| C2. A malformed answer is asked for again at most twice, then it is `malformed_output`. | `test/role.test.ts`: "asks again at most twice after a malformed answer" |
| C3. An answer of another model, or of an unnamed one, is `model_mismatch`, whatever it says. | `test/role.test.ts`: "an answer of another model is a failure, whatever it says" |
| C4. A refusal is `provider_refusal` and is not retried. | `test/role.test.ts`: "a refusal is final and is not retried" |
| C5. A provider that does not answer is an `outage` with its cause. | `test/role.test.ts`: "a provider that does not answer is an outage with its cause" |

## Schemas

| Law | Test |
|---|---|
| S1. A schema that a constrained decoder cannot express is refused, never loosened. | `test/lower.test.ts`: "a schema that cannot be expressed is refused, never loosened" |
| S2. Making optional keys nullable for a decoder is undone exactly. | `test/lower.test.ts`: "property: an optional key made nullable comes back as absent" |
| S3. No answer makes reading it slow. | `test/lower.test.ts`: "a code fence around an answer is taken off in linear time, whatever is inside" |
| S4. JSON that is nested too deeply to be recorded counts as broken. | `test/keys.test.ts`: "a call nested so deeply that it cannot be written down is discarded, not thrown" |

## Keys

| Law | Test |
|---|---|
| K1. A key never leaves the package in an event, an error or the provider object, even if the server sends it back. | `test/keys.test.ts`: "never leave the package in an event, an error or the provider itself" |
| K2. It does not leave in pieces either, however the server cuts it. | `test/keys.test.ts`: "do not leave in pieces either, and nothing else is lost" |
| K3. A key comes only from the environment variable that the configuration names. | `test/keys.test.ts`: "come only from the environment variable the configuration names" |
| K4. The key for OpenAI does not go to another endpoint just because it is set. | `test/keys.test.ts`: "the key for OpenAI is not sent to another endpoint unless the configuration says so" |
| K5. A key does not follow a redirect. | `test/keys.test.ts`: "a redirect is refused, so that a key cannot follow it to another host" |
| K6. A request carries a fixed list of headers, and nothing else from the environment. | `test/keys.test.ts`: "the SDKs send only a fixed list of headers and take nothing from the environment but the named key" |

## Command-line clients

The clients are other people's programs, so nothing is assumed about them. Each one is rehearsed against a server on this machine before it sees anything real, is asked which settings it applies before every prompt, and each real request is compared with what the client was given.

`cli.test.ts` proves the laws with stand-ins that misbehave on demand. `cli-installed.test.ts` rehearses the installed clients, and `cli-live.test.ts` takes them all the way through the provider, with servers on this machine in place of the vendors'. The last two are skipped, visibly, where the clients are not installed. No test calls a model.

| Law | Test |
|---|---|
| I1. A client that adds anything to a request in its rehearsal never sees a real one. | `test/cli.test.ts`: "a client that adds anything to a request in the rehearsal never sees the real one" |
| I2. An answer to a changed request, or to one without a record, is discarded before any of it is shown. | `test/cli.test.ts`: "an answer to a request that was changed, or of which there is no record, is discarded unseen" |
| I3. A client starts in an empty directory with a home and an environment of its own, and the prompt is not among its arguments. | `test/cli.test.ts`: "run in an empty directory with an environment and a home of their own, the prompt not among the arguments" |
| I4. The installed Claude Code passes the rehearsal for every model it is listed with, with a prompt full of commands, file mentions and skill names. | `test/cli-installed.test.ts`: "the installed claude sends exactly what it is given" |
| I5. The installed Codex passes the same rehearsal, with a home full of settings, hooks, servers and memories. | `test/cli-installed.test.ts`: "the installed codex sends exactly what it is given" |
| I6. Codex is not used with a home that holds instructions or skills: no switch turns them off. | `test/cli.test.ts`: "codex is not used with a home that holds instructions or skills, or without a login" |
| I7. A client that applies settings of an organisation or of the machine, or does not say whether it does, gets no prompt: they can start programs and read prompts. | `test/cli.test.ts`: "a client that applies settings of an organisation or of the machine never gets the prompt" |
| I8. The installed Claude Code obeys I7. | `test/cli-live.test.ts`: "claude with settings of an organisation gets no prompt, and neither do their hooks" |
| I9. So does the installed Codex. | `test/cli-live.test.ts`: "codex with settings of an organisation gets no prompt, and neither do their hooks and servers" |
| I10. One attempt is one request: a client cannot ask again by itself. | `test/cli.test.ts`: "only the first answer counts: a client cannot ask again by itself after a refusal or a cut-off answer" |
| I11. The installed Claude Code asks once, however the answer ends, and the ending arrives. | `test/cli-live.test.ts`: "claude asks once, and the ending of the answer arrives" |
| I12. So does the installed Codex. | `test/cli-live.test.ts`: "codex asks once, and the ending of the answer arrives" |
| I13. An ending that the client made up for a broken stream is not taken for the model's. | `test/cli.test.ts`: "an ending that the client made up is no ending: its result says what happened" |
| I14. A refusal, or a call of a tool that nobody offered, is never an empty answer. | `test/cli.test.ts`: "a refusal and a call of a tool that nobody offered are never an empty answer" |
| I15. The effort reaches the model as it was asked for, or nothing does. | `test/cli.test.ts`: "a client that would drop the requested effort never sees the request" |
| I16. Cancelling stops the client and what it started. | `test/cli.test.ts`: "cancelling stops the client and what it started" |
| I17. It stops a rehearsal as well. | `test/cli.test.ts`: "cancelling during the rehearsal ends the request at once, and the rehearsal with it" |
| I18. Cancelling does not stop Codex while it renews its login before a request: the old one no longer works. | `test/cli.test.ts`: "codex is never stopped while it renews its login: the old one no longer works" |
| I19. Calls at the same time renew it only once. | `test/cli.test.ts`: "calls at the same time renew a login of codex only once" |
| I20. A client ends with the program that started it, and leaves no private text behind. | `test/cli.test.ts`: "a client does not outlive the program that started it, and leaves no private text behind" |
| I21. A client that never stops talking is stopped. | `test/cli.test.ts`: "a client that never stops talking is stopped" |

## Limits

What this package cannot guarantee:

- **A cut prompt (A6).** It shows only in the token count. A server that cuts and reports no usage cannot be caught. Neither can one whose window is smaller than the declared one and that drops the beginning of a prompt while the model writes. In languages without spaces, and in texts made of long numbers, only a prompt cut to a small part is noticed. A tokenizer that joins words across spaces would be taken for a cut; none of the 19 tried does.
- **Refusals in words.** A model that declines in plain text gives a role malformed output, never a value. One that declines inside a valid object cannot be told from one that answers.
- **Node.** Its own `fetch` gives up after 300 s of silence, with an error that is retried. On Bun, which the product runs on, our limit counts.
- **What a client adds.** A few constant lines cannot be switched off: Claude Code sends a billing line, one sentence about itself, today's date in UTC and a token count. Everything else fails the rehearsal. An update of a client can therefore stop its provider until this package is adapted.
- **What a client says of itself.** I2 rests on its own record of what it sent (Claude Code: `OTEL_LOG_RAW_API_BODIES`, documented; Codex: its trace, not documented), and I7 on its own answer (Claude Code: `get_settings`, not documented; Codex: its app-server). In the rehearsal the record and what really arrived must pass the same check. If one of them disappears, the provider stops working instead of going on without it.
- **What an organisation starts.** Its hooks for the start and end of a session and its key helper run when Claude Code is asked for its settings. They get nothing of ours.
- **What the vendor's server adds** to a prompt is not visible from here.
- **Which ending.** When a structured answer through Claude Code breaks off inside its object, the client does not say whether it was cut off or refused, so it is malformed output.
- **Codex** has no switch for the output limit, so `maxOutput` has no effect there. A login that it renews in the middle of a request, because the server no longer takes the old one, can still be lost by cancelling at that moment. One that it renews before a request is finished even after a cancel, so Codex can run for some seconds longer than the attempt.
- **Processes.** A host that is killed by a signal cannot stop its clients, and a helper that has left the process group of its client cannot be stopped at all.
