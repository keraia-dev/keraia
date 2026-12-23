# Laws of the model providers

Each law names the test that proves it. A test in `tools/architecture.test.ts` checks that every test named here exists.

## Attempts

| Law | Test |
|---|---|
| A1. An attempt never throws and ends with exactly one `stop`, whatever the provider does. | `test/stream.test.ts`: "ends with exactly one stop, the last event, however the response ends" |
| A2. A response that breaks off is an error, never a short answer, at whatever byte it breaks. | `test/wire.test.ts`: "cut off at any byte is an error that can be retried, or the whole answer" |
| A9. An answer is whole only with the end that its protocol has, also where a finish reason came before. | `test/openai-chat.test.ts`: "an answer without the last line of the protocol was cut off, although it has its finish reason" |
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
| T7. Arguments that hold one key twice are no arguments: `JSON.parse` would keep the last and say nothing. | `test/stream.test.ts`: "arguments that say one thing twice are no arguments" |
| T2. A call of a tool when none was offered is malformed output. | `test/stream.test.ts`: "a call of a tool that nobody offered is no answer" |
| T3. A response that ended in order to call a tool and holds no call is malformed output. | `test/stream.test.ts`: "a response that ended to call a tool and holds no call is no answer either" |
| T4. Calls are put together however a server numbers their parts: none is lost, mixed with another or delivered twice, and each has an ID of its own. | `test/openai-chat.test.ts`: "calls are put together however a server numbers their parts" |
| T5. Tool calls inside a structured answer follow the same rules as native ones. | `test/lower.test.ts`: "an answer without calls ends the turn, a broken one is malformed, a cut one brings no calls" |
| T6. A turn with a broken call does not spoil the history. | `test/openai-chat.test.ts`: "a turn with a broken call can go back into the history" |

## Time

| Law | Test |
|---|---|
| Z1. Silence ends an attempt: after 120 s before the first byte and after 60 s between two, or after what `timeouts` of the model says. Signs of life without an answer, such as pings, prolong it, but not for ever. | `test/anthropic.test.ts`: "pings keep a stream alive while the model thinks, silence does not" |
| Z2. No limit of an SDK comes before ours. | `test/anthropic.test.ts`: "no limit of the SDK comes before ours" |
| Z3. A response that is far longer than the output limit allows, or than 16 MiB, is broken off. | `test/openai-chat.test.ts`: "a response that never ends is broken off" |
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
| M9. The alias of a model is only sent. The answer has to name the model itself, so an alias that leads to another model is found out. | `test/alias.test.ts`: "is another one if the alias leads to another model" |
| M10. A server that only repeats the alias has not named the model that answered. | `test/alias.test.ts`: "is unknown if the service only repeats the alias" |
| M11. The host that a gateway names in its answer stays in the record of the call (`raw`). It decides nothing. | `test/openai-chat.test.ts`: "keeps the name of the host that a gateway gives, and invents none" |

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
| K7. A key is found in the spellings of addresses and headers as well, and so are the private parts of an address. | `test/keys.test.ts`: "are recognized in the spellings that servers use for them" |
| K3. A key comes only from the environment variable that the configuration names. | `test/keys.test.ts`: "come only from the environment variable the configuration names" |
| K4. The key for OpenAI does not go to another endpoint just because it is set. | `test/keys.test.ts`: "the key for OpenAI is not sent to another endpoint unless the configuration says so" |
| K10. Neither does the key for Anthropic. | `test/keys.test.ts`: "the key for Anthropic is not sent to another endpoint unless the configuration says so" |
| K5. A key does not follow a redirect. | `test/keys.test.ts`: "a redirect is refused, so that a key cannot follow it to another host" |
| K6. A request carries a fixed list of headers, and nothing else from the environment. | `test/keys.test.ts`: "the SDKs send only a fixed list of headers and take nothing from the environment but the named key" |
| K8. What is for a server on this computer never goes through a proxy that the environment names. Everything else still does. | `test/proxy.test.ts`: "never sees a request to a server on this computer, through any adapter, and still sees all others" |
| K9. An alias reaches no error either: it may hold the number of an account. | `test/alias.test.ts`: "does not show the alias in an error" |

## Further protocols

Google's own protocol (`gemini`) and the Responses API (`openai-responses`) obey the laws above as well. `test/protocols/laws.test.ts` puts the same questions to both of them, `gemini.test.ts` and `openai-responses.test.ts` prove what each has of its own. The servers in these tests take only requests that the vendor documents. No answer of a real server has confirmed them yet.

| Law | Test |
|---|---|
| P1. A request forbids the server to keep it, and has no tool of the server: Gemini. | `test/protocols/gemini.test.ts`: "sends what Google documents, stores nothing and has no tool of the server" |
| P2. The same: Responses. | `test/protocols/openai-responses.test.ts`: "sends what OpenAI documents, stores nothing and has no tool of the server" |
| P3. An answer with anything from a tool of the server in it is no answer: Gemini. | `test/protocols/gemini.test.ts`: "an answer with anything from a tool of the server is refused, for nobody asked for one" |
| P4. The same: Responses. | `test/protocols/openai-responses.test.ts`: "an answer with anything from a tool of the server is refused, for nobody asked for one" |
| P5. Every reason to stop that Google lists has one meaning, and those without a usable answer are errors. | `test/protocols/gemini.test.ts`: "every reason to stop has one meaning, and those without a usable answer are errors" |
| P6. So has every way in which a Response can end. | `test/protocols/openai-responses.test.ts`: "every way to end has one meaning, and those without a usable answer are errors" |
| P7. A prompt that Google blocked is an error, not an empty answer. | `test/protocols/gemini.test.ts`: "a prompt that was blocked is no answer" |
| P8. The pieces of a text are the text that the answer ends with, or the answer is malformed. | `test/protocols/openai-responses.test.ts`: "a stream that contradicts itself is malformed, never half an answer" |
| P9. A turn goes back with its signatures, part by part as it came, and can be made again from its record: Gemini. | `test/protocols/gemini.test.ts`: "a turn goes back with its signatures, part by part as it came" |
| P10. The same with its reasoning: Responses. | `test/protocols/openai-responses.test.ts`: "a turn goes back with its reasoning, item by item as it came" |
| P18. A turn made again from its record has each ID at its own call, in whatever order the ledger holds the calls. | `test/protocols/openai-responses.test.ts`: "a turn made again from its record has each ID at its own call, in whatever order the ledger holds them" |
| P11. An effort that Gemini does not have is refused before anything is sent. | `test/protocols/gemini.test.ts`: "an effort reaches the model as it was asked for, or nothing is sent" |
| P12. A model that thinks in silence has the time that its vendor gives it: Gemini 20 minutes, Responses 10 minutes between two bytes. `timeouts` of the model wins. | `test/protocols/laws.test.ts`: "a model that thinks in silence has the time that its vendor gives it" |
| P13. Thoughts, cached tokens and what only the total shows are counted, and what nobody reported is absent. | `test/protocols/gemini.test.ts`: "usage counts thoughts, tool prompts and what only the total shows, and is absent when nobody reported it" |
| P14. A model that Google has replaced by another one is found out. | `test/protocols/gemini.test.ts`: "another model that answers is found out" |
| P15. Remarks on the way to a structured answer are no part of it. | `test/protocols/openai-responses.test.ts`: "a structured answer uses text.format, and remarks on the way are not part of it" |
| P16. The key for a vendor goes to no other address just because it is set. | `test/protocols/laws.test.ts`: "the key for the vendor goes to no other address unless the configuration says so" |
| P17. An event without its empty line did not arrive. | `test/protocols/events.test.ts`: "an event without its empty line did not arrive" |

## Catalogue

| Law | Test |
|---|---|
| E1. An entry is data about how a server spells the protocol. It replaces no field of a request of ours, and switches no search, storage, plugin or fallback on at the server. | `test/catalog/ways.test.ts`: "replace no field of a request and switch nothing on at a server" |
| E2. Without an entry no byte of a request is different. | `test/catalog/dialect.test.ts`: "that says nothing changes no byte of a request" |
| E3. A further finish reason gets a meaning that exists already. An unknown one stays malformed. | `test/catalog/dialect.test.ts`: "gives further finish reasons a meaning that exists, and no word of the protocol another one" |
| E4. An effort that a provider does not have is refused before anything is sent, never replaced by another. | `test/catalog/dialect.test.ts`: "an effort the server does not have is refused before anything is sent, never replaced by another" |
| E5. Every entry with `openai-chat` is compared with what its documentation lists. | `test/catalog/ways.test.ts`: "are all compared with their documentation" |
| E6. The key of a service goes to the address of that service only. | `test/catalog/resolve.test.ts`: "a mistake is named before anything is sent, with the setting it is in" |
| E7. What a person writes wins over the entry, and a model that nobody knows is not refused. | `test/catalog/resolve.test.ts`: "a model that the catalogue does not know is not refused, and its window is taken to be small" |
| E8. The list of models is the file that was checked in, with its source, licence and hash. No code fetches a new one. | `test/catalog/snapshot.test.ts`: "is the file that was checked in, byte for byte" |
| E9. Looking for what is available names variables and never shows a value. | `test/catalog/available.test.ts`: "a service is ready when its variable is set, and a variable is told by its name only" |
| E10. It asks only servers on this computer, at both of its addresses, reads at most a megabyte and does not wait longer than for one. | `test/catalog/available.test.ts`: "a slow or an endless list is given up, and nobody waits longer than for one" |
| E11. It starts no program, and takes no other program for a model server. | `test/catalog/available.test.ts`: "another program on the port is not taken for the server, and a silent one is told apart" |
| E12. A recommended auditor is of another family than the writer, and suits the role. | `test/catalog/advice.test.ts`: "prefers what is ready, never something else than an auditor that suits, and names the variable if nothing is" |
| E13. The page for users says of every service what its entry says. | `test/catalog/page.test.ts`: "says of every service what its entry says" |

## Command-line clients

The clients are other people's programs, so nothing is assumed about them. Each one is rehearsed against a server on this machine before it sees anything real, is asked which settings it applies before every prompt, and each real request is compared with what the client was given. Nobody here signs in, and nobody reads what a client has saved.

A client answers questions, and it takes part in a conversation in step with our loop ([design.md](../../docs/agents/design.md)). The laws L1 to L13 hold for both clients, and one suite proves them (`test/support/client-laws.ts`). It runs four times: for Claude Code in `test/cli/claude-installed.test.ts` and for Codex in `test/cli/codex.test.ts` and `test/cli/codex-installed.test.ts`, each with a stand-in and with the installed client. The stand-ins also misbehave on demand. The installed clients run with an invented sign-in, with servers on this machine in place of the vendors' and without a keychain; where they are not installed, their tests are skipped, visibly. No test calls a model.

| Law | Test |
|---|---|
| L1. A client sends one request for each release. Any other one ends the session, is counted, and its answer is thrown away. | `test/support/client-laws.ts`: "one request for each release: a call waits here, and its result is what lets the next one go" |
| L2. No call runs and no result goes back before the answer that asked for it is with the caller. | `test/support/client-laws.ts`: "one request for each release: a call waits here, and its result is what lets the next one go" |
| L3. A request that goes on exactly from what the client has seen brings only what is new. Any other begins a new client session with the whole conversation. | `test/support/client-laws.ts`: "a word of a person in the middle of a turn begins a new session with the whole conversation" |
| L4. What a client sends is our system prompt, our tools, the conversation and the known additions of its version. Otherwise nothing of the answer is passed on. | `test/support/client-laws.ts`: "what it sends is our system prompt, our tools and the conversation, whole and unchanged" |
| L5. Only the endings `tool_use` and `end` leave a client session in use. | `test/support/client-laws.ts`: "the session is not used again, and whatever it sent by itself is counted" |
| L6. After an interrupt nothing of the client is passed on, and it sends no request any more. | `test/support/client-laws.ts`: "after an interrupt nothing of it is passed on, and it asks nothing any more" |
| L7. When this process is killed, the client and its private folder are gone within 10 s. | `test/support/client-laws.ts`: "when the program is killed the client and its private folder are gone within 10 s" |
| L8. No address and no token is in an event, an error or a raw answer, and no variable that could hold a token is read. | `test/support/client-laws.ts`: "no address and no token is in an event or a raw answer, and no variable that could hold one is read" |
| L9. A client gets no key. It pays as the person has seen it, or it does not start. | `test/support/client-laws.ts`: "a client that pays with a key does not start before the person has seen that" |
| L10. Asking a client for its state sends nothing to a model, starts no login, and is over after 15 s. | `test/support/client-laws.ts`: "asking for its state sends nothing to a model, starts no login, and is over after 15 s" |
| L11. One start at a time per vendor, and one process per sign-in for Codex. | `test/cli/codex.test.ts`: "conversations, questions and the question for its state share it, at the same time and one after the other" |
| L12. A client that can renew a sign-in can save it. | `test/support/client-laws.ts`: "when four begin at once and the login has ended, it is renewed once, and the saved one works" |
| L13. A client with an invented sign-in reaches no keychain of this computer. | `test/confine.test.ts`: "AGENT-34 a client with an invented login can neither read nor write a keychain" |

What decides whether a request goes on in a session is one piece of code for both:

| Law | Test |
|---|---|
| L14. A client session goes on only if the request continues exactly what the client has seen. | `test/cli/conversation.test.ts`: "a new session gets the whole conversation, and the old one ends" |
| L15. There are never two sessions for one conversation, and the old one has ended before the new one begins. | `test/cli/conversation.test.ts`: "the old one has ended before the new one begins" |
| L16. A session that nobody uses is ended after its time, however long a call may wait. When too many are open, the one that has waited longest makes room, never one that is answering. | `test/cli/conversation.test.ts`: "the one that has waited longest makes room, never one that is answering" |
| L17. In the text of a new beginning nothing can pass for a line of its own. | `test/cli/conversation.test.ts`: "no text in it can pass for a line of its own" |
| L18. The address of the account does not leave in pieces either, wherever the stream cuts it. | `test/cli/conversation.test.ts`: "the address does not leave in pieces, wherever the stream cuts it, and nothing else is lost" |

What goes to a client, and what comes back:

| Law | Test |
|---|---|
| I1. Claude Code: a client that adds anything to a request in its rehearsal never sees a real one. | `test/cli/claude.test.ts`: "a client that adds anything to a request in the rehearsal never sees the real one" |
| I32. Codex: the same, and the question for its state then says `client_adds_text`. | `test/cli/codex.test.ts`: "a client that changes anything in the rehearsal never sees the real request, and the state of the client says so" |
| I2. Claude Code: an answer to a changed request, or to one without a record, is discarded before any of it is shown. | `test/cli/claude.test.ts`: "an answer to a request that was changed, or of which there is no record, is discarded unseen" |
| I33. Codex: the same. | `test/cli/codex.test.ts`: "an answer to a request that was changed, or of which there is no record, is discarded unseen" |
| I34. Each part of a conversation is compared in its place. Only results may come in another order. | `test/cli/codex.test.ts`: "each part of a conversation is compared in its place, results in any order" |
| I3. A client starts in an empty directory. Its environment is a list of names with the home of the person on it, where their sign-in is, and with no key and no token. The prompt is not among its arguments. | `test/cli/codex.test.ts`: "it starts in an empty folder with a list of variables; no key, no token and no prompt is among what others can see" |
| I35. The same for Claude Code. | `test/cli/claude.test.ts`: "no token, no key and nothing else of the person's environment reaches it" |
| I4. The installed Claude Code passes the rehearsal of a question for every model it is listed with, with a prompt full of commands, file mentions and skill names. | `test/cli/claude-installed.test.ts`: "a question holds exactly what we gave it, although the home is full of other things" |
| I36. It passes that of a conversation too. Models to which it gives orders of its own are refused as agents. | `test/cli/claude-installed.test.ts`: "models to which the client gives orders of its own are refused as agents, before anything is sent" |
| I5. The installed Codex passes one rehearsal for both, with every model it lists and every effort, in a home full of settings, hooks, servers and memories. | `test/cli/codex-installed.test.ts`: "it passes its rehearsal with every model it lists and every effort, in a home full of settings, hooks, servers and memories" |
| I6. Of what a person has set up for Codex, only a global `AGENTS.md` keeps us from using it: no switch turns that off. The refusal names the way out. | `test/cli/codex.test.ts`: "a global AGENTS.md is refused with the way out of it, whether we see the file or only the client reads it" |
| I37. Everything else, such as hooks, servers, skills, memories and the tone, stays out of a request, starts nothing and stays as it is. | `test/cli/codex-installed.test.ts`: "whatever a person has set up stays out of a request, starts nothing, and stays as it is" |
| I7. A client that applies settings of an organisation or of the machine, or does not say whether it does, gets no prompt: they can start programs and read prompts. | `test/cli/codex.test.ts`: "with settings of an organisation or of the machine it gets no prompt" |
| I38. The same for Claude Code. | `test/cli/claude.test.ts`: "a client that applies anything foreign never gets the prompt" |
| I8. The installed Claude Code obeys that. | `test/cli/claude-installed.test.ts`: "with settings of an organisation it gets no prompt, and neither do their hooks" |
| I9. So does the installed Codex. | `test/cli/codex-installed.test.ts`: "with settings of an organisation it gets no prompt, and neither do their hooks and servers" |
| I10. A question to Claude Code is one request: it cannot ask again by itself. | `test/cli/claude.test.ts`: "only the first answer counts: a client cannot ask again by itself after a refusal or a cut-off answer" |
| I11. The installed Claude Code asks once, and the ending arrives. | `test/cli/claude-installed.test.ts`: "it asks once, the ending of the answer arrives, and the login stays as it was" |
| I12. The installed Codex does not try again by itself after a failure. | `test/cli/codex-installed.test.ts`: "failures are sorted, and say what the person can do" |
| I13. An ending that Claude Code made up for a broken stream is not taken for the model's. | `test/cli/claude.test.ts`: "an ending that the client made up is no ending: its result says what happened" |
| I39. Codex: an answer that breaks off after any event but the last is none. | `test/cli/codex.test.ts`: "an answer that breaks off after any event but the last is none" |
| I14. A refusal, or a call of a tool that nobody offered, is never an empty answer. | `test/cli/codex.test.ts`: "a call is no answer to a question, and neither is a refusal an empty one" |
| I40. A cut answer calls no tool. | `test/cli/codex.test.ts`: "a cut answer calls no tool, whatever ending it has" |
| I15. The effort reaches the model as it was asked for, or nothing does. | `test/cli/claude.test.ts`: "a client that would drop the requested effort never sees the request" |
| I41. A prompt that is too long fails in words after which our loop begins a new epoch. No client makes a summary in its place. | `test/cli/codex-installed.test.ts`: "when the window is nearly full the client makes no summary of its own" |
| I42. A result arrives whole, or the attempt fails. | `test/cli/codex.test.ts`: "a result that was cut makes the attempt fail, and so do words that are not those of the model" |

How a client runs:

| Law | Test |
|---|---|
| I16. Cancelling a question stops Claude Code and what it started. | `test/cli/claude.test.ts`: "cancelling stops the client and what it started" |
| I43. Cancelling ends a turn of Codex and not its process, which others use as well. That one is made to end with its helpers when nobody needs it. | `test/cli/codex.test.ts`: "a stubborn one is made to end, with its helper" |
| I17. Cancelling stops a rehearsal as well. | `test/cli/codex.test.ts`: "an interrupt during the rehearsal ends the request at once, and the rehearsal with it" |
| I18. Nothing interrupts or ends Codex while it renews the sign-in: the old one no longer works, and the new one would be lost. | `test/cli/codex-installed.test.ts`: "an interrupt while it is renewed does not cost the person the sign-in" |
| I19. Conversations that meet the end of a sign-in together all go on, and the saved one works. | `test/cli/codex-installed.test.ts`: "when it ends while three conversations run, all go on, and the saved one works" |
| I44. When the person has signed out or in again in a terminal, nothing goes on with the old sign-in. | `test/cli/codex.test.ts`: "when the person has signed out or in again in a terminal, nothing goes on with the old sign-in" |
| I20. A client ends with the program that started it, and leaves no private text behind. | `test/cli/claude.test.ts`: "a client does not outlive the program that started it, and leaves no private text behind" |
| I45. A client is asked to end before it is made to: SIGTERM to it alone, 5 s, and only then SIGKILL and the end of what it has started. A program of the system, such as `security` at a dialog, is left alone. | `test/cli/process.test.ts`: "only the client is asked to end, and what it has started goes after it, never a program of the system that may wait at a dialog" |
| I46. No client goes on without the watcher that would end it. | `test/cli/process.test.ts`: "no client goes on without its watcher" |
| I21. A client that never stops talking is stopped. | `test/cli/codex.test.ts`: "one that dies in an answer, or never stops talking, gives a failure that is tried again, with a new process" |
| I47. After an update a client is rehearsed again, and the process of the old version ends first. | `test/cli/codex.test.ts`: "after an update the next request goes to a new process, rehearsed again, and the old one ends first" |
| I22. A client runs in a sandbox of the system. It reaches the network, but no program on this machine through a socket, a port or a signal, neither the folders it is kept from nor any place to write but its own. | `../server/test/model/MODEL-08.test.ts`: "reaches neither the server nor the project nor any other program here" |
| I23. Where the sandbox is missing, or a proxy on this machine would lead around it, no client is started, not even for a question about itself. | `test/cli/codex.test.ts`: "where it cannot be confined it is not started, not even for a question about itself" |
| I24. A client that is asked who is signed in gets the same list of variables as for a call, without a key and without a token, and only two words of its answer come back. | `test/cli-status.test.ts`: "a client is asked in an empty folder, no key and no token is among its variables, and only two words of its answer come back" |
| I25. Codex is not told to renew its sign-in when it is asked, and no server of the person is started for that. | `test/cli-status.test.ts`: "Codex is asked without a prompt and without a renewal, in the folder that the person has signed in to for Keraia" |
| I26. Clients with one sign-in start one after the other. Claude Code may then run several times; Codex runs once (L11). | `test/cli-status.test.ts`: "clients with the same sign-in run one after the other, and whoever waits can give up" |
| I48. Who pays is what was said last. Paid credits stay noted until an answer says that they are over. | `test/cli-status.test.ts`: "who pays is what was said last; paid credits stay noted until an answer says that they are over" |
| I27. A protected folder stays closed inside a folder that the client may write to. The system goes by the path, so the folders above it can be neither renamed nor cloned: under another name the project could be read. | `test/confine.test.ts`: "a protected folder inside a writable one can be neither read nor changed, under no name" |
| I28. A client that may write to its workspace only cannot clone a folder above the project into it. The list of those folders goes up to `/`, because the system looks only at the path of the folder that is cloned and not at what lies in it, so any one of them would bring the project along. | `test/confine.test.ts`: "a client that may write to its workspace only cannot take a copy of the project there" |
| I29. Files and folders beside a protected one are not concerned: they can be made, changed, replaced, removed and cloned. | `test/confine.test.ts`: "beside a protected folder everything works as before" |
| I30. A client that is asked who is signed in can write only where it keeps its own things: its folder, and Claude Code its file in the home and the keychain of the login. | `test/cli-status.test.ts`: "a client that is asked can store a renewed sign-in where it always does, and changes nothing else in the home" |
| I31. The output of a client is over shortly after its end, also if somebody it has left behind keeps it open. | `test/cli-status.test.ts`: "an answer counts although somebody whom the client has left behind keeps its output open" |

## Limits

What this package cannot guarantee:

- **The host behind a gateway.** Only OpenRouter names it in the answer by what we have read, and only in Chat Completions we keep it. For Hugging Face, Vercel and OpenCode the ledger names the model and not who ran it. OpenRouter tells more about its choice if a request asks for it with a header, and ours do not.
- **What an entry of the catalogue rests on.** `checked.how` says it. With `documentation` no server has answered us: the stand-in in the tests refuses what the vendor does not list, but a vendor can differ from its own documentation.
- **The abilities of a listed model.** They come from models.dev. Its limits of the output are often wrong, so ours is never more than a quarter of the window. A wrong ability shows as a refused request, never as a wrong label.
- **A cut prompt (A6).** It shows only in the token count. A server that cuts and reports no usage cannot be caught. Neither can one whose window is smaller than the declared one and that drops the beginning of a prompt while the model writes. In languages without spaces, and in texts made of long numbers, only a prompt cut to a small part is noticed. A tokenizer that joins words across spaces would be taken for a cut; none of the 19 tried does.
- **A client that only listens to its own word (I22).** It may read what the user may read, apart from the folders named to it, because its login, its settings and its libraries lie in many places. So a client that disobeys its switches could send a file of the user to the network. It could not get to the project or to the server.
- **The keychain.** A client reads its sign-in there through a service of the system. To store one it writes `~/Library/Keychains/login.keychain-db` itself, with a lock `.fl…` beside it. Tried with `security` and a keychain made for it: without these two names storing ends with "Operation not permitted", with them it works. Nobody repeats that, since such a trial can open a dialog on the screen of a person. So a client that keeps its sign-in there gets both names, for a call as well as for a question about itself (L12), and in a rehearsal neither them nor the services (L13). Claude Code keeps it there on macOS, Codex with `cli_auth_credentials_store = "keyring"` or `"auto"`. Whether Codex can store a renewed one there from our sandbox is not checked. A client that waits at a dialog of the keychain gives `no_answer` or `timeout`: we do not see the dialog.
- **Ways around the path (I27).** We have closed those we know: renaming, swapping, links and cloning. The probe tries renaming, links and cloning, also by the path of the volume, on every machine before the first client starts. For cloning it needs `/usr/bin/perl`; on a macOS without that no client starts.
- **Refusals in words.** A model that declines in plain text gives a role malformed output, never a value. One that declines inside a valid object cannot be told from one that answers.
- **Long answers.** 16 MiB hold about 48,000 tokens of a server that sends each token in an event of its own with 350 bytes around it. A longer answer ends as `timeout`.
- **Node.** Its own `fetch` gives up after 300 s of silence, with an error that is retried. On Bun, which the product runs on, our limit counts.
- **What a client adds.** A few constant lines of Claude Code cannot be switched off: a billing line, one sentence about itself, today's date in UTC, a token count and the address of the account, which we take out of every answer. Codex 0.174.0 adds nothing to the conversation. Everything else fails the rehearsal. An update of a client can therefore stop its provider until this package is adapted.
- **What a client says of itself.** I2 rests on its own record of what it sent (Claude Code: `OTEL_LOG_RAW_API_BODIES`, documented; Codex: the trace of its app-server, not documented), and I7 on its own answer (Claude Code: `get_settings`, not documented; Codex: its app-server). In the rehearsal the record and what really arrived must pass the same check. If one of them disappears, the provider stops working instead of going on without it.
- **What an organisation starts.** Its hooks for the start and end of a session and its key helper run when Claude Code is asked for its settings. They get nothing of ours.
- **What the vendor's server adds** to a prompt is not visible from here.
- **Storing (P1).** We say no in every request. Whether a server obeys cannot be seen, and what a vendor keeps to detect abuse is not covered by it. Google Cloud has no such field.
- **Models without a stream.** OpenAI does not say that `gpt-5.5-pro` and `o3-pro` can stream, so their abilities are not listed. Everything here is a stream.
- **Which ending.** When a structured answer through Claude Code breaks off inside its object, the client does not say whether it was cut off or refused, so it is malformed output.
- **Codex** has no switch for the output limit, so `maxOutput` has no effect there. It shortens the schema of a tool to what it knows, so it gets the rest in words, and it does not tell the model that a result is an error, so such a result begins with `Error: `. The window is the one its own list of models gives, which can be larger than that of an account.
- **A sign-in that Codex renews.** With an invented one, Codex 0.174.0 lost the new sign-in when its process was ended while it renewed it in the middle of a turn (2026-12-23). We wait for the end of that (I18). If this server is killed in that second, nobody waits, and the person has to sign in again. When the vendor turns a request away because the sign-in has ended, Codex sends the same one again, up to three times in all; these are not counted as requests of its own. That a person has signed in anew is seen by the time of `auth.json`; with a sign-in in the keychain it is seen only at the next start.
- **Processes.** A helper that has left the process group of its client is not found, so it goes on after the client has ended. A computer that loses its power leaves the private folder behind.
