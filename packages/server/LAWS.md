# Laws of the server

What the skeleton guarantees and every module may rely on. Each law names the test that proves it. A test in `tools/architecture.test.ts` checks that every test named here exists. The cases of `docs/server/edge-cases.md` are not listed here: `bun run cases` says which of them have a test. The author of a module adds the laws of that module when its cases are green.

## Contract

| Law | Test |
|---|---|
| T1. Types, routes, parameters and error codes of the API come from `docs/api/openapi.yaml`. A change there fails here until the generated files follow. | `test/skeleton/contract.test.ts`: "the generated files are what docs/api/openapi.yaml says now" |
| T2. The validator accepts every recorded example of the contract. | `test/skeleton/contract.test.ts`: "every answer is valid, with undocumented fields as errors" |
| T3. It refuses each of them after any one field was added or changed in type. | `test/skeleton/contract.test.ts`: "a recorded answer with one change is refused" |
| T4. `codes.ts` has every code with the status and the details of the contract. | `test/skeleton/tables.test.ts`: "has the status and the details of the table in README.md" |
| T9. What an error says about the fate of a command is what README 4.2 says for that code. | `test/skeleton/tables.test.ts`: "says what became of a command as the table in README.md 4.2" |
| T10. No refusal says that nothing was recorded while the ledger has the key, also one from before the lookup. | `test/skeleton/http.test.ts`: "no refusal says `no` about a key that is recorded" |
| T5. `limits.ts` has every limit of the contract. A new row in the tables of the contract fails until it is there. | `test/skeleton/tables.test.ts`: "has the value of every row in README.md 8 and server.md 2.3" |
| T6. An operation without a module answers 501 and is missing in `getCapabilities`; every other one is listed. | `test/skeleton/slice.test.ts`: "the capabilities name exactly the operations that do not answer not_implemented" |
| T7. A refused request writes nothing, and of several reasons the first one in the order of the contract is given. | `test/skeleton/http.test.ts`: "each check of a request answers with its code, and the first one that fails wins" |
| T8. An answer never shows an exception. The log has its class and place, not its text. | `test/skeleton/http.test.ts`: "an exception shows neither its text nor its place" |
| T11. The name of a project in health is foreign text like any other: it turns nothing on a terminal and looks like no label. | `test/skeleton/slice.test.ts`: "the name of a project turns nothing on a terminal and looks like no label" |

## Commands and events

| Law | Test |
|---|---|
| W1. The events of one command are written together after `decide` has returned, or not at all. | `test/skeleton/writer.test.ts`: "writes everything after decide has returned, as one command" |
| W2. A `decide` that throws or appends something invalid writes nothing. | `test/skeleton/writer.test.ts`: "writes nothing if decide throws, if an event is not valid, or if there are too many" |
| W3. A state or a transaction is useless after the call that received it. | `test/skeleton/writer.test.ts`: "cannot be used after its call, and neither can a state" |
| W4. Commands of the document kernel join the transaction. One that would read its own events, which are not there yet, is stopped. | `test/skeleton/writer.test.ts`: "lets a kernel command join, and stops one that reads what it has just appended" |
| W5. No event names a person unless that person asked for the command. | `test/skeleton/writer.test.ts`: "cannot be named by the server's own work, nor another person by a request" |
| W6. An answer and a frame leave after the sync, and both show the event. | `test/skeleton/slice.test.ts`: "a command goes from the socket to the ledger, to an open stream and into the next answer" |
| W7. The same key never leads to a second event, wherever the process died. | `test/skeleton/steps.test.ts`: "SIGKILL at a step, then the shipped entry point on the same folder" |
| W8. After a failed write nothing more is written or shown, and the outcome is called unknown. | `test/skeleton/steps.test.ts`: "sync: the outcome is unknown, for this key until the restart, and nothing more is written" |
| W9. A listener that fails harms neither the command nor the other listeners. | `test/skeleton/writer.test.ts`: "a listener that throws takes nothing from the others or from the command" |
| W10. Streams have no gap and no repetition: over a reconnect, and for a client that falls behind. | `test/skeleton/ports.test.ts`: "tells a client that fell out of the buffer, and goes on from the ledger" |

## Start

| Law | Test |
|---|---|
| S1. Until a person has answered what has to be decided, a start changes no byte of the folder and calls nobody. | `test/start/START-18.test.ts`: "shown with values, and until a person agrees no byte changes and nobody is called" |
| S2. An agreement holds for exactly the settings with the values that were shown, for this folder and on this machine. | `test/start/START-18.test.ts`: "START-18 the agreement holds for these values on this machine, and a change asks again and shows what was allowed" |
| S3. A ledger that is not the one this machine remembers is opened only after a person has accepted its last event. `Site.received` says what nobody here vouches for. | `test/start/START-19.test.ts`: "START-19 (d) rewritten while the server was stopped, with a chain that is right: asked, and everything counts as received" |
| S4. After a crash nobody is asked, however far the ledger went. | `test/start/START-19.test.ts`: "START-19 (b) longer than remembered after a crash: starts, and nothing is received" |
| S5. Whatever ends a start, the next one needs no person, except for a torn end. | `test/start/START-11.test.ts`: "START-11 killed at any step while it took over a lock, the next start needs no person" |
| S6. The lock decides who is the server. Whoever does not have it touches neither the socket nor `server.json`. | `test/start/START-03.test.ts`: "while the other one became the server, the second leaves everything alone" |
| S7. A server removes only the socket and the files it has made, also when a successor is already there. | `test/start/START-12.test.ts`: "START-12 an old server that ends late does not take the socket of its successor with it" |
| S8. The socket is bound in a folder that is ours alone, under another name, and gets its own when it is closed to everybody else. Without such a folder there is no socket. | `test/start/START-14.test.ts`: "START-14 without a private folder there is no socket at all, and none that others could reach is used" |
| S9. Every program that uses the socket can: its path has at most 103 bytes, and `server.json` in the project names it. | `test/start/START-14.test.ts`: "START-14 (a) a path of 150 bytes: curl and Python reach the server through the path in server.json" |
| S10. A project has one spelling. Lock, socket, record and `project.root` use it, whatever path was given. | `test/start/START-15.test.ts`: "START-15 a link, other letter case, another normal form and the path of the data volume lead to one server" |
| S11. No protected entry of a project is a link or has a second name, and nothing in `work`, `out`, `library` or `bundles` is a project. | `test/start/START-20.test.ts`: "refused with both paths, whether it looks complete or not, and nothing is written" |
| S12. No file of the folder a program is called from, and no variable, puts code into it. | `test/start/START-15.test.ts`: "no program of ours runs or reads anything that lies there" |
| S13. Every reason a start fails for is one line of the launcher with a code, its details and, where a command helps, that command. | `test/start/START-01.test.ts`: "START-01 what the check of the ledger finds is the reason of the launcher, never only a line of the log" |
| S14. `ok: true` comes only after health was asked through the published path and named this folder and this instance. | `test/start/START-01.test.ts`: "START-01 what the launcher promises is true: the instance it names answers under the published path" |
| S15. The ledger of every released version opens and goes on, and no line of it is rewritten. | `test/start/START-20.test.ts`: "START-21 the ledger of 0.1.0 opens, no line of it is rewritten, its checks keep their version, and it goes on" |
| S16. The launcher says its one line, and `keraia stop` answers, whatever lies in the folder: pipes, links, folders and files that nobody may read. | `test/start/START-01.test.ts`: ": the launcher says its one line, and stop has an answer" |
| S17. A person is asked about every setting that reaches out. | `test/start/START-18.test.ts`: "START-18 no private setting is left out by mistake" |
| S18. What the launcher shows of a foreign folder cannot hide or turn anything else on a terminal. | `test/start/START-18.test.ts`: "START-18 in a terminal no character of a value hides or turns the others, and a parser still gets the value itself" |
| S19. A launcher whose server somebody else restarts, or overtakes, goes on until one runs. If somebody has stopped it, the launcher says so. | `test/attack/launchers.test.ts`: "START-03 others restart the server right after it was ready, before the launcher has seen it, and more often than it tries by itself" |
| S20. The question whether a received project is trusted names the variable of every key that a provider would send, also one that the settings leave to a default. A kind of provider nobody has looked at does not pass unasked. | `test/start/START-18.test.ts`: "START-18 every key that a provider would send is named, also one that the settings leave to a default" |
| S21. The end of a ledger is remembered only when the drive has it. So nobody is asked after a write that failed or a power cut. | `test/start/START-19.test.ts`: ": the next start asks nobody, because the ledger is still ours" |
| S22. The end is remembered last of all, right before the lock is given back. What a stop records at its very end is ours as well. | `test/writer/WRITER-13.test.ts`: " of the stop is recorded under the lock or not at all" |
| S23. A project that was moved is still ours, also when another one has taken its place. A copy is not. | `test/start/START-19.test.ts`: "START-19 a project that was moved is still ours when another one lies at its old place by now, and also when both change places" |
| S24. If the writer has to end during a start, the launcher hears why: no space, no folder, no lock, or a folder that cannot be written. | `test/start/START-11.test.ts`: ": the launcher hears that, not of a mistake of the server, and nothing is left" |
| S25. `server.json` comes last: whoever finds it finds the socket and the token it names. | `test/start/START-12.test.ts`: "START-12 server.json comes last: whoever finds it finds the socket and the token that it names" |
| S26. A living owner keeps its lock on every volume that a start accepts, also on one that gives a file its number with its first byte. | `test/start/START-05.test.ts`: "START-05 on exFAT, which gives a file its number with its first byte, a living owner keeps its lock, also one that it took over" |
| S27. The launcher does not wait for a server that has ended, also if somebody it has left behind keeps its output open. | `../cli/test/launch.test.ts`: "a server that ends without its line is noticed, although somebody it has left behind keeps its output open" |

What START does not promise. An account that can write the state folder of this user can forge the record; it could as well replace the program. A ledger that grew while its server was crashed is taken for ours if it contains the last position that was remembered. On a volume without owners others can read and change the project, and health says so. Whether macOS synchronises `~/Documents` cannot be seen.

## Check of the ledger

| Law | Test |
|---|---|
| L1. The lock comes first, then the socket, then the check. Until its last line only health is answered. | `test/writer/load.test.ts`: "nothing but health is answered before the last line was checked" |
| L2. The check leaves room for requests and says how far it is. | `test/writer/load.test.ts`: "requests are answered between the slices, and the progress grows" |
| L3. A damaged ledger ends the start and stays as it is. The socket goes before the lock, so no successor loses its own. | `test/writer/load.test.ts`: "a damaged last line ends the start: first the socket goes, then the lock, and no byte has changed" |

## Writer

| Law | Test |
|---|---|
| WR1. What a client was told is in the ledger, and the ledger alone says what became of a command, at whatever step the process died. | `test/writer/WRITER-01.test.ts`: ": the ledger alone decides, and the key leads to one command" |
| WR2. Until the sync of an event has returned no byte about it leaves the server, not even in a refusal. | `test/writer/WRITER-02.test.ts`: "while the sync runs no byte about the event leaves the server; the sync " |
| WR3. What a client has seen survives a power cut, also if an earlier server failed to sync it. | `test/writer/WRITER-04.test.ts`: "after a failed sync, no event that a client of the next server has seen is lost in a power cut" |
| WR4. Whatever a power cut leaves opens, or asks for a recovery that loses nothing acknowledged. | `test/writer/WRITER-05.test.ts`: "whatever a power cut leaves opens, or asks for a recovery, with everything that was acknowledged" |
| WR5. Health says `device` only if the drive was told to write, and a flush that fails is never replaced by a weaker one. | `test/writer/WRITER-05.test.ts`: "a flush that fails is an error and never replaced by a plain sync" |
| WR6. No part of a command is ever in force. | `test/writer/WRITER-06.test.ts`: "a command cut anywhere is refused as torn, and the recovery removes it as a whole" |
| WR7. Several events without a command are written only where each beginning is true alone. | `test/writer/WRITER-06.test.ts`: "outside of the writer only a known list appends several events without a command" |
| WR8. After a write that failed nothing follows, whoever waits, and the next start decides from the file. | `test/writer/WRITER-08.test.ts`: ": nothing follows it, and the next start decides from the file" |
| WR9. The server stops writing before the disk is full. | `test/writer/WRITER-09.test.ts`: "below 512 MiB the server only reads, before the ledger meets a full disk; noticed " |
| WR10. A ledger that somebody replaced, edited or locked gets no event, and stays as it is. | `test/writer/WRITER-10.test.ts`: ": the next command is refused, and what is there now stays as it is" |
| WR11. Nothing is written where the project was, after it was moved or deleted. | `test/writer/WRITER-11.test.ts`: ": nothing is written at either place, and the server says why it ends" |
| WR12. A closed writer writes neither events nor blobs. | `test/writer/WRITER-13.test.ts`: "of the stop is recorded under the lock or not at all" |
| WR13. What a command records was computed at its own position in the ledger, however long it waited. | `test/writer/WRITER-14.test.ts`: ": the recorded checks are those that verify computes in ledger order" |
| WR14. An event that contradicts an earlier one is refused before it is written, by the rules with which a ledger is opened. | `test/writer/WRITER-15.test.ts`: "whatever the writer has accepted can be folded and opened again" |
| WR15. A command that is too large is refused before its first byte. | `test/writer/WRITER-16.test.ts`: "4,096 events are one command, and 4,097 are refused before the first byte" |
| WR16. An event names a blob only after its content and its name are on the disk. | `test/writer/WRITER-19.test.ts`: "content, name and every new folder are synced in this order, and then the event" |
| WR17. Order comes from positions, never from the time. | `test/writer/WRITER-20.test.ts`: "with jumps of a day and a year between events the ledger says the same as without, times aside" |
| WR18. A server that has lost its lock finds out within 5 s without a command. From then on it touches neither the socket nor `server.json` nor what is remembered. | `test/writer/WRITER-10.test.ts`: "WRITER-10 without a command the first server finds out within 5 s, and leaves socket, server.json and what is remembered to the second" |
| WR19. A blob that the disk refuses ends the writer like an event would, whatever its clean-up says. Only what passes by itself, such as a lack of descriptors, is the fault of one command. | `test/writer/WRITER-08.test.ts`: " while a blob is stored: the writer ends as well, before anything is appended" |
| WR20. A server that is killed again and again, at whatever moment, has every acknowledged command in its ledger once, has shown nothing else, and asks nobody at the next start. | `test/writer/crashes.test.ts`: ", with repeated keys: what clients were told is what the ledger says, once, and no start asks a person" |

Three things these laws do not promise. A change of the same size in an old event is not noticed while the server runs: it answers from memory, so clients still get the original event, and the next start refuses the file. A server without the full flush (`durability: os`) can lose acknowledged events in a power cut. And the free space that the system reports is an estimate, so a full disk may still be met; the outcome of that command is then unknown.

## Keys and persons

| Law | Test |
|---|---|
| C1. A known key gets the answer of its command, whatever has happened since, and nothing is written. The ledger alone knows the keys. | `test/commands/repetition.test.ts`: "a signature is recorded once and its answer repeated" |
| C2. A key stands for one method, path and body. Everything else that comes with it is refused, during the first request, after it and after a restart. | `test/commands/repetition.test.ts`: "only the same request is a repetition, while the first one is" |
| C3. A command runs once and to its end, although the request is repeated meanwhile and its client goes away. | `test/commands/repetition.test.ts`: "the second request gets the result of the first, although the first client has gone" |
| C4. A refusal does not use up the key. | `test/commands/repetition.test.ts`: "a refusal does not use up the key" |
| C5. After a failed write no answer says that nothing was recorded, until the next start has read the file. | `test/commands/history.test.ts`: "after a failed write no answer says `no` before the next start has read the file" |
| C13. No refusal says that nothing was recorded about a key that may have done something, wherever the request was sent: nobody has looked yet, the first request is on its way, or its write failed. | `test/commands/history.test.ts`: "at an address the server does not have, it says `no` about no key that may have done something" |
| C6. No command acts on a history its client has not seen. | `test/commands/history.test.ts`: "no command acts on a history its client has not seen, and one that is behind does no harm" |
| C7. An operation records the event types of its contract and no others, and names a person only if it is marked as an act of one. | `test/commands/person.test.ts`: "an operation records exactly the events of its contract, and names a person only if one acts" |
| C8. Work of the server never says that a person did something. | `test/commands/person.test.ts`: "work of the server cannot record that a person did something" |
| C9. A recovery records only what closes open work, as the kernel, and no result. | `test/commands/person.test.ts`: "a recovery records only the listed events, as the kernel, and never a verdict or an answer" |
| C10. What `getCommand` calls `not_recorded` never will be: from then on neither a request nor the journal can use the key. | `test/commands/outcome.test.ts`: "never will be: the lost request arrives after the answer and is refused" |
| C11. Whatever is not certain is `unknown`, and asking changes nothing about it. | `test/commands/outcome.test.ts`: "after a failed write no key is settled until the next start has read the file" |
| C12. A stop works when nothing can be written, also if that comes out during this very command. | `test/commands/stops.test.ts`: "works although it is the first to find out" |
| C14. Commands of one session, and decisions, are decided in the order in which they arrived, however long each prepares. | `test/attack/order.test.ts`: "WRITER-18 the messages of one session keep their order, however long each of them prepares" |
| C15. A stop waits for the earlier messages of its session, and never for a branch. | `test/attack/order.test.ts`: "HTTP-16 a stop does not wait for a branch of the same session that still prepares" |
| C16. In whatever order clients, faults, stops and restarts come, everybody gets an answer, and none of them says what the ledger does not. | `test/attack/random.test.ts`: "WRITER-18 any order of requests, repetitions, failures and stops, seed " |

## Stop, faults and load

| Law | Test |
|---|---|
| LF1. A command is recorded and answered, or neither, whenever a stop comes. | `test/life/LIFE-01.test.ts`: "whenever the signal comes, a command is recorded and answered, or neither" |
| LF2. Work ends before the streams, and `bye` follows the last event. No client can hold up the stop. | `test/life/LIFE-01.test.ts`: "connections that say nothing, or half of something, do not hold up the stop" |
| LF3. The lock is free only when nothing can be written any more. A stop that has to give up leaves it to the next start, which says so. | `test/life/LIFE-02.test.ts`: "after the deadline the processes are ended, clients hear `bye`, and the lock stays" |
| LF4. A stop ends within 11 seconds, and at once after a second SIGTERM or SIGINT. | `test/life/LIFE-02.test.ts`: "processes that do not end get one second more, and no longer" |
| LF5. After an exception that nobody expected this process records nothing more. | `test/life/LIFE-03.test.ts`: "a command on its way is not recorded any more, and its key can be used again" |
| LF6. A machine that slept is neither overloaded nor late: every timer comes once and looks first whether its result is there. | `test/life/LIFE-04.test.ts`: "a stop whose work ended while the machine slept is a stop in good order" |
| LF7. When nothing can be recorded, work ends without being asked, and a stop still works. | `test/life/LIFE-06.test.ts`: "the server itself ends calls, programs and jobs, records nothing, and goes on answering" |
| LF8. A server that nobody can reach makes its socket again. It makes nothing where its project is not any more. | `test/life/LIFE-08.test.ts`: "the server says so, makes nothing at the old path, and ends" |
| LF9. What gives way under load is a list without checks, gates, ledger frames, decisions and stops. Modules of `packages/host` cannot ask for it. | `test/life/LIFE-11.test.ts`: "nobody who checks or talks to the generator can ask whether to leave something out" |
| LF10. The log holds codes, places and IDs, stays below 30 MiB and never stops the server. | `test/life/LIFE-10.test.ts`: "the log is private and holds places and codes, never the text of an error, a setting or a request" |
| LF11. A server goes on when neither its log nor its standard error can be written any more. | `test/life/LIFE-10.test.ts`: "not even a standard error that nobody reads any more ends the server then" |
| LF12. No deadline refuses somebody whose answer, body or first attempt is there. | `test/attack/timers.test.ts`: "LIFE-04 an answer that was ready is sent, and one that was not is refused" |
| LF13. Several people who end or restart the server at the same time get one end in good order. | `test/attack/launchers.test.ts`: "LIFE-02 two `keraia stop` are one stop in good order, not one that has lost its patience" |
| LF14. With a ledger of 100,000 events nothing keeps the others waiting for more than 50 ms. | `test/attack/large.test.ts`: "neither the start nor a command, a refusal, a reader or the stop keeps the others waiting" |
| LF15. Clients that take every descriptor do not keep the server from recording. | `test/life/LIFE-09.test.ts`: "LIFE-09 clients that take every descriptor do not keep the server from recording, and service comes back" |

## HTTP

| Law | Test |
|---|---|
| H1. A request whose `Host` is not exactly ours is refused before anything else is looked at. | `test/http/admission.test.ts`: "HTTP-02 a Host that is not exactly ours is refused before anything else, and the connection ends" |
| H2. No web page can send a command, open a stream or read an answer unless its origin was allowed at the start, also if somebody forwards the socket to a port. | `test/http/admission.test.ts`: "HTTP-05 a page that reaches the socket through a forwarded port is refused there" |
| H3. A port is open on loopback only, on both of its addresses or not at all. | `test/http/port.test.ts`: "every loopback address answers, and no other address of the machine does" |
| H4. Whoever uses the port shows the token of this start, which is in one private file and nowhere else. | `test/http/port.test.ts`: "it is in that file and nowhere else" |
| H5. No byte of a request is read as a second request, and a body that ends too early is no command. | `test/http/framing.test.ts`: "HTTP-07 every request of the corpus ends as the table says, and no byte is read twice" |
| H6. A body is read completely, within its time and size, before anything acts on it. A stop does not wait for it. | `test/http/framing.test.ts`: "HTTP-14 a body that trickles in is given up after its time, and the connection ends" |
| H7. A parameter that cannot exist gets the answer of an unknown one and reaches no module. `getCommand`, which has an answer for every key, calls it invalid. | `test/http/routes.test.ts`: "HTTP-08 a value that cannot be one gets the answer of an unknown ID, on every route, and reaches nothing" |
| H8. A body has one meaning: no repeated field, no rounded number, no replaced character. Otherwise it is refused. | `test/http/bodies.test.ts`: "HTTP-09 a value that changes on the way is refused on every command" |
| H9. The text of an exception is neither in the answer nor in the log nor on the standard error, at whatever stage of a request, also in the middle of a stream. | `test/http/errors.test.ts`: "HTTP-10 an exception with a key in its text shows none of it, at whatever stage" |
| H10. Stored bytes go out as an attachment without a type of their own, whatever they are. | `test/http/blobs.test.ts`: "a page, a picture with a script and a file with a hostile name go out as an attachment without a type" |
| H11. Traffic with models and answers of registries are never served. | `test/http/blobs.test.ts`: "what is never served is refused by name, and an unknown name says no more than that" |
| H12. Stored bytes that do not match their name are refused, also a part of them. For parts the check is repeated once a minute. | `test/http/blobs.test.ts`: "a blob that is not what the ledger names is refused, whole and in parts" |
| H13. A reader that stops reading costs no memory worth naming and is cut off. | `test/http/blobs.test.ts`: "eight readers of 50 MB that stop reading cost next to nothing and are cut off in the end" |
| H14. A request that finds no place leaves nothing behind and says when to come back. | `test/http/load.test.ts`: "HTTP-15 a request that finds no place leaves nothing behind, and the same key works later" |
| H15. While every place is taken, a person can still ask for health and decide. | `test/http/load.test.ts`: "HTTP-16 while every place is taken a person can still ask, decide and stop, and nobody else gets their places" |
| H16. A query that takes too long is refused and gives its place back. | `test/http/load.test.ts`: "a query that takes too long is refused and gives its place back" |
| H17. Both stops find a place at any load, because their contract knows no refusal for want of one. | `test/http/load.test.ts`: "HTTP-16 health answers and both stops work even if the reserved places are taken, too" |
| H18. No private setting and no key is in the log, also where a module writes the text of an error into an entry. | `test/http/errors.test.ts`: "a server whose settings are full of them shows none, not even where a module writes the text of an error into the log" |
| H19. What a real browser sends for a hostile page changes nothing and shows it nothing, and it runs no script of stored bytes. | `test/http/admission.test.ts`: "HTTP-04 a real browser sends no command and reads nothing for a hostile page, even if that knows the token" |
| H20. The log hides the value of every key that a provider reads, also of one that the settings leave to a default. | `test/http/errors.test.ts`: "the redactor knows every key that a provider reads, also one that the settings leave to a default" |

## Files in out/

A file above 64 MiB counts as somebody else's. A file of a finished build that a person deletes does not come back until the next build.

| Law | Test |
|---|---|
| B1. A build is recorded, with a blob for every file, before any file changes. It follows from the events before it. | `test/build/BUILD-01.test.ts`: "BUILD-01 a build is made from the events before it, also if the document changes while it is stored" |
| B2. The report goes first and comes back last. Where it lies with its hash, every other file was written. | `test/build/BUILD-01.test.ts`: "BUILD-01 the build with a blob for every file is recorded first, and the report is written last" |
| B3. A build that a crash cut off is finished by the next start with the same bytes. If that fails, the server starts all the same. | `test/build/BUILD-02.test.ts`: ": no mixture looks finished, and the next start or the same command gives the same bytes" |
| B4. Two builds of one document never mix, and an older one never comes after a later one. | `test/build/BUILD-01.test.ts`: "BUILD-01 two builds of one document are written one after the other, each complete, and the later one stays" |
| B5. A file is Keraia's only if its hash is one that was built for its path. Size, time and the report in the folder say nothing. | `test/build/BUILD-05.test.ts`: "BUILD-05 files that agree with each other and with a forged report are still found" |
| B6. Anything else is overwritten only after a person has agreed, and then a copy stays in `edited/`, which no other copy replaces. | `test/build/BUILD-04.test.ts`: "BUILD-04 an edited file refuses the build, also with its old size and time, and with consent there is a copy of it" |
| B7. That also holds for an edit during a write, up to the last look before the rename. The system calls after that look are not covered. | `test/build/BUILD-04.test.ts`: " is not overwritten, and the job names the file" |
| B8. Nothing is written, read or removed through a link or outside `out/<document>`, also if a person has agreed to replace files. | `test/build/BUILD-07.test.ts`: ": the target is unchanged and gets no text" |
| B9. Release, PDF and restart take the text from the ledger's blobs, never from the folder or a new build. | `test/build/BUILD-03.test.ts`: "BUILD-03 after a signature the files come from the blobs of the build that was signed, whatever the present builder would make of it" |
| B10. After a build no file of an earlier one is left. A section that is gone leaves a file without text, for the `\input` of a manuscript. | `test/build/BUILD-06.test.ts`: "BUILD-06 after its claim was rejected nothing in the folder has the text of it, and the old PDF is gone" |
| B11. The output is called current only while every label, text and cited work is the one that was built. | `test/build/BUILD-08.test.ts`: ": the output is stale at once and after a restart, names the claims, and the next build makes it current" |

## Files in work/

| Law | Test |
|---|---|
| WF1. When a turn goes on, nothing that its command has started is alive, and the list of files was taken afterwards. | `test/workspace/WORK-01.test.ts`: ": the turn goes on, nothing is left, and the list is taken afterwards" |
| WF2. A command does not outlive the server. The next start ends what is left before it looks at `work/` or lets another begin. | `test/workspace/WORK-03.test.ts`: "WORK-03 the start ends the processes of the run before it looks at work/ or lets a command begin" |
| WF3. The text of a write of the agent is in the ledger before it is in the file. | `test/workspace/WORK-04.test.ts`: "WORK-04 the text of ws_write is known as the agent's before the file has it" |
| WF4. What an interrupted command has left is recorded with its run, once. | `test/workspace/WORK-04.test.ts`: "WORK-04 what a command has written belongs to its run, or to nobody, and is no source" |
| WF5. A change that no recorded act explains has no author, and no copy of it becomes a source. | `test/workspace/WORK-02.test.ts`: "WORK-02 a file that appears after the command has an unknown author, and no copy of it is a source" |
| WF6. A file of the agent is refused at the import, whatever wrote it, and one that nobody can judge waits. | `test/workspace/import.test.ts`: "WORK-05 a file that left work/ during a command waits, and a new copy of it is taken" |
| WF18. What a person had put into `work/` before the agent wrote anything stays theirs. | `test/workspace/WORK-05.test.ts`: "WORK-05 (d) what the person had put into work/ before the agent wrote anything stays the person's" |
| WF19. A command does not start if `work/` has become a link, also if that happens after its preparation. | `test/workspace/neighbours.test.ts`: "START-16 work/ becomes a link after a command was prepared and before it starts: it does not start" |
| WF7. A person restores a file only if it is the one they saw, and never while a command runs. | `test/workspace/WORK-07.test.ts`: "WORK-07 not while a command runs, and afterwards the command is not said to have done it" |
| WF8. What a write replaces is kept, also if nobody had recorded it. | `test/workspace/WORK-07.test.ts`: "WORK-07 a file that is not the one the person saw is not replaced" |
| WF9. Without a sandbox that has passed its test there is no shell, and health says so. | `test/workspace/WORK-08.test.ts`: "WORK-08 without a sandbox that passes its test there is no shell, and everybody can see why" |
| WF10. A command reaches neither the socket nor the port of this server, nor its ledger, settings or built text. | `test/workspace/WORK-08.test.ts`: "WORK-08 neither socket nor port, neither ledger nor settings nor built text" |
| WF11. A key in the environment of the server is in no output and no stored byte. | `test/workspace/WORK-11.test.ts`: "WORK-11 a command can ask for no other process, and the key is in no stored byte" |
| WF12. A command has no terminal and no open file of the server. | `test/workspace/WORK-12.test.ts`: "WORK-12 a command has neither, although the server runs in a terminal with everything open" |
| WF13. Nothing in `work/` leads a route or a tool out of it, stops it or makes it fail for the rest. | `test/workspace/WORK-13.test.ts`: "WORK-13 links, pipes and odd names stop nothing and show nothing, on every route and with every tool" |
| WF14. No command runs without a complete list of the files before it. | `test/workspace/WORK-17.test.ts`: "WORK-17 too many files, or a file that nobody can read: no command, no event, and the model learns the numbers" |
| WF15. A command that fills the disk is ended, and the ledger still takes a decision. | `test/workspace/WORK-16.test.ts`: "WORK-16 it fills the volume: it is stopped, the ledger still takes a decision, and nothing is deleted" |
| WF16. Output is read to the end and kept in part, and what is lost is named. | `test/workspace/WORK-15.test.ts`: "WORK-15 3 GB are read to the end, 8 MiB are kept, and the server answers all the time" |
| WF17. What a client loads or gets back is the content of the file, byte for byte. | `test/workspace/WORK-18.test.ts`: "WORK-18 (b) a restored file has the same bytes, and `expected` is the hash of what is on the disk" |

What it cannot guarantee:

- An event has the content of at most 2,000 changed files, none above 32 MiB, and none of a command that was ended for a full disk. The others are counted, their hashes are in the list, and there is no way back to them.
- If a write fails after it was recorded, the ledger names a content that the file never had, until somebody looks at `work/` again.

## Sessions

RUN: the commands about sessions in `src/sessions`, and the loop of the generator in `packages/host/src/loop`. The ledger is all it knows: what comes next is read from it before every step, so a server that died and one that did not go on alike. The laws that the catalogue gives this module (6.9) are checked over the ledger of every scenario in `test/sessions`, by `laws.ts`, which shares no code with the loop.

| Law | Test |
|---|---|
| RN1. Whatever moment the server dies at, the next one closes what is open once, asks no model, waits for a person, and ends with the document of an undisturbed run. | `test/sessions/RUN-27.test.ts`: "killed at any commit of a session, the next server closes what is open, waits for a person and ends with the same document" |
| RN2. Every message of a person that was accepted is in the list of exactly one answered call, and in that request. | `test/sessions/RUN-02.test.ts`: "under a random schedule every accepted message is in the list of exactly one call" |
| RN3. A steer comes behind all results of the batch. It cancels nothing and never stands between two results. | `test/sessions/RUN-01.test.ts`: "a steer comes after all results of the batch, and queued messages each get a turn of their own" |
| RN4. Of a stop and an answer the one that was recorded first counts. After a stop an answer is evidence, and nothing it asks for is done. | `test/sessions/RUN-11.test.ts`: "an answer that was complete before the stop and recorded after it is evidence, and nothing it asks for is done" |
| RN5. The effect of a call and its end are one command. After a stop there is neither. | `test/sessions/RUN-14.test.ts`: "a tool commit is there with its end, or it is not there and the call was stopped" |
| RN6. A stop names a turn and touches no other. | `test/sessions/RUN-14.test.ts`: "a stop for a turn that has ended does not touch the next one" |
| RN7. A plan counts only as the person saw or sent it, and only the newest can be confirmed. | `test/sessions/RUN-07.test.ts`: "of two confirmations with different edits one is recorded, exactly as that person sent it" |
| RN8. Before a plan is confirmed nothing is written, and nothing that was written under another plan. | `test/sessions/RUN-10.test.ts`: "a plan is confirmed while the answer streams: none of its calls runs, and a new epoch begins" |
| RN9. What stands behind a call that waits for a person, or that hands the document over, does not run. | `test/sessions/RUN-09.test.ts`: "in the same answer does not run" |
| RN10. The generator does not write over an edit that it could not know of. | `test/sessions/RUN-08.test.ts`: "written before the person's edit does not replace it, and the next one may" |
| RN11. What the kernel refuses comes back word for word. No other check stands in its place, and after ten refusals in a row a person has to look. | `test/sessions/RUN-23.test.ts`: "a model that gets nothing but refusals is stopped before the limit" |
| RN12. Every pause has a way out, and a message that has to wait is told for what. | `test/sessions/RUN-04.test.ts`: "a session paused for" |
| RN13. A query leaves only after a person has let exactly this call go. | `test/sessions/RUN-06.test.ts`: "after a restart nobody can let the query go" |
| RN14. A digest is a function of the ledger before it. Whoever has the ledger can make it again. | `test/sessions/RUN-17.test.ts`: "with an epoch at every step each message is delivered once, and every digest can be made again" |
| RN15. An epoch for size begins only where something can be left out. So neither epochs nor requests go on without end. | `test/sessions/RUN-18.test.ts`: "in a small window there is never an epoch without an answer in the one before" |
| RN16. A document has one live session per branch, and a new one begins only behind the last end of the old one. | `test/sessions/RUN-19.test.ts`: "a session that goes on takes the waiting messages along, after the last end of the old one" |
| RN17. A branch begins only where every request and every call is closed, and it leaves the parent alone. | `test/sessions/RUN-20.test.ts`: "from every event of a session a branch is refused, or it begins with a history that a provider accepts" |
| RN18. Labels, handles and the summary of a branch are those of a ledger in which the other branch never was. | `test/sessions/RUN-21.test.ts`: "a branch knows what stands on its own path and nothing else" |
| RN19. Verdicts and edits start no turn, set no counter back and are told once. | `test/sessions/RUN-24.test.ts`: "start nothing, and go into the next request once" |
| RN20. The document is handed over with every claim settled and nothing unread that steers. | `test/sessions/RUN-26.test.ts`: "on both sides of the commit a steer is either read first or opens the document again" |
| RN21. A session has the settings it began with, or it does not go on. The answer names what changed and never shows a value. Another choice of models is one for new sessions and does not end it. | `test/sessions/RUN-28.test.ts`: "a session does not go on under other settings: the answer names them, nothing is recorded, and a new session can" |
| RN22. The kernel confirms a plan only where the person chose that with the session, once, and nobody inherits the choice. | `test/sessions/RUN-29.test.ts`: "a session that goes on from this one does not inherit the choice, and neither does a branch" |
| RN23. No more sessions run than there are places, and nobody makes a second step before the others have made theirs. | `test/sessions/RUN-30.test.ts`: "four of ten sessions run, six say that they wait for a place, and the places go round" |
| RN24. The prompt of the generator has a version, and a change of a word is a new one. | `../host/test/loop/prompt.test.ts`: "the prompt has a version, and a change of a word is a new one" |
| RN25. A turn of a provider goes back to it as it came, made from the recorded answer. | `../host/test/loop/native.test.ts`: "is made again from the recorded answer" |
| RN26. In the next request every call has its own name, arguments and result, also if a broken one stood before it. | `test/sessions/protocols.test.ts`: "a broken call before a good one: in the next request each has its own name, arguments and result" |
| RN27. What a vendor signed or encrypted comes back to it from the ledger as it was, step after step: Google. | `test/sessions/protocols.test.ts`: "Google gets its signatures and thoughts back unchanged from the ledger, step after step" |
| RN28. The same: Responses. | `test/sessions/protocols.test.ts`: "a Responses server gets its reasoning items back unchanged from the ledger, step after step" |
| RN29. Whoever reads a plan that the kernel has confirmed can sign it as it is, once, and answers for the title of the document from then on. The work goes on under it. | `test/sessions/RUN-29.test.ts`: "RUN-29 whoever reads the plan later signs it, once and as it is, and answers for the title of the document" |
| RN30. Nobody waits for a check that is never going to be asked for. What the kernel rejects goes back to the agent with the reason. | `test/sessions/RUN-26.test.ts`: "RUN-26 a claim with a wrong number is not waited for, and the agent is told what is wrong with it" |

## Checks of support

Rules of `packages/host/src/verify`, `src/audit` and `src/outside/checker.ts`.

| Law | Test |
|---|---|
| AU1. A verifier passes a claim only with one whole answer that comes in time, agrees with itself and names words which the kernel finds in the passage. Everything else is `inconclusive`, with a reason. | `test/audit/AUDIT-06.test.ts`: " is no verdict (" |
| AU2. An auditor that passes a claim and its opposite has passed neither. | `test/audit/changes.test.ts`: "an auditor that passes a claim and its opposite has understood neither" |
| AU3. The first verdict of a verifier on a version counts. A later one counts only in place of a technical failure, also if it is better. | `test/audit/AUDIT-18.test.ts`: "AUDIT-18 the first verdict of a verifier counts, whatever it says later, in every sequence of up to three" |
| AU4. However an audit is started, twice, by whom and when, each version is asked about once, as long as the same auditor answers. | `test/audit/AUDIT-13.test.ts`: ": one call for each version, and the first verdict stays" |
| AU5. A verdict belongs to the version it was asked about. One that comes late is recorded, and never helps the next version. | `test/audit/AUDIT-08.test.ts`: " of the auditor for version 1 comes after " |
| AU6. A pass counts only once an audit by the same auditor has come to its end behind it, with all its probes. A failure counts at once. | `test/audit/AUDIT-11.test.ts`: "AUDIT-11 a crash after verdict " |
| AU7. An audit has an end in the ledger after a crash, a cancel and an empty account, with the counts of what is there. No verdict is lost, and no claim stays pending because its audit died. | `test/audit/AUDIT-12.test.ts`: "AUDIT-12 a crash after any of the results leaves no claim pending and asks for no verdict twice" |
| AU8. A document has one audit at a time. Its list is fixed when it starts, and what is handed in meanwhile is audited afterwards. | `test/audit/AUDIT-14.test.ts`: "AUDIT-14 an audit keeps its list, and what is handed in meanwhile gets an audit of its own afterwards" |
| AU9. No claim stays verified on the word of an auditor that was replaced, also by another model behind the same name. A gate starts a bounded number of audits. | `test/audit/AUDIT-15.test.ts`: "AUDIT-15 another model answers behind the same name in the middle of an audit" |
| AU20. If the first model comes back behind its name, its first verdicts count again, and the audit that found out comes to its end. | `test/audit/AUDIT-15.test.ts`: "AUDIT-15 the first model comes back behind the name: its first verdicts count again, and no audit is in vain" |
| AU10. A verdict of the checker is no audit, also if both are one model with one prompt. | `test/audit/AUDIT-04.test.ts`: "AUDIT-04 one model is checker and auditor: the checker says " |
| AU11. The answer to a probe changes no label. A client learns neither the altered statement nor which question was a probe. | `test/audit/AUDIT-05.test.ts`: "AUDIT-05 a probe the auditor misses verifies nothing, and one it catches rejects nothing" |
| AU12. A share without data is `null`. If claims are verified on the word of such an auditor, it is weak. | `test/audit/AUDIT-16.test.ts`: "AUDIT-16 claims are verified and every probe was inconclusive: no rate, so the auditor is weak" |
| AU13. Every request of the generator is the same byte for byte, whatever the auditor says, also after a restart. | `test/audit/AUDIT-01.test.ts`: "AUDIT-01 every request of the generator is the same, whatever the auditor says" |
| AU14. A verifier is shown a statement, its passages and what kind of source they are from. Nothing of the conversation reaches it. | `test/audit/AUDIT-01.test.ts`: "AUDIT-01 the auditor gets the claim, the passages and their frame, and nothing of the conversation" |
| AU15. What the agent is told of a conclusion does not depend on what the auditor said of its premises, also in the digest of a new epoch. A person is told. | `test/audit/AUDIT-01.test.ts`: "AUDIT-03 a conclusion from a claim that the auditor rejected looks to the agent like any other" |
| AU16. The agent reads neither the text nor the size of a built file, by tool or by command. | `test/audit/AUDIT-02.test.ts`: "AUDIT-02 the agent reads nothing below out/, neither with a tool nor with a command" |
| AU17. The work of the checker follows from the ledger, and nobody pays for it before the session goes on. | `test/audit/AUDIT-10.test.ts`: "AUDIT-10 after a crash with 5 of 10 checks recorded, exactly the other five are asked about" |
| AU18. The order in which verdicts arrive changes neither labels nor attempts nor what is parked. | `test/audit/AUDIT-09.test.ts`: "AUDIT-09 the order in which the verdicts on one line arrive changes nothing" |
| AU19. At most four questions of an audit are open, and each verdict is recorded with the end of its call. | `test/audit/AUDIT-17.test.ts`: "AUDIT-17 50 claims: four questions at once, a crash after 20 verdicts, and the next audit asks 30 and its own probes" |
| AU21. The auditor is asked about each quotation once, with the paragraphs beside it in the source. It can fail for one reason, and its label stays what the kernel made of its words. | `test/audit/AUDIT-19.test.ts`: "AUDIT-19 a quotation is judged with the paragraphs around it, and can fail for one reason only" |
| AU22. A neighbouring paragraph is shown as text of the source. It can neither close a marker of the question nor stand outside of one. | `test/audit/AUDIT-19.test.ts`: "AUDIT-19 orders in a neighbouring paragraph stay text of the source, also with the markers of a question" |
| AU23. `audit.started` announces every question but those about an opposite, and each is paid for under the role `auditor`: claims, quotations, probes and honest questions alike. | `test/audit/AUDIT-19.test.ts`: "AUDIT-19 every question is announced and paid for as one of the auditor: quotations, honest ones and all" |
| AU24. Beside each kind of probe stands an honest question, if the sources offer one. How many of these were rejected is counted on its own, so an auditor that rejects everything is found out. | `test/audit/AUDIT-20.test.ts`: "AUDIT-20 an auditor that rejects everything notices every probe, and the honest questions find it out" |
| AU25. What was turned round of a claim that the auditor rejects may be right, so no share counts it. What was made of quotations is in no share about paraphrases. | `test/audit/AUDIT-20.test.ts`: "AUDIT-20 what was turned round of a claim that the auditor rejects may be true, so it is in no count" |
| AU26. No probe has a form that none of the claims has: joined sentences, or a passage of a further work. | `test/audit/AUDIT-20.test.ts`: "AUDIT-05 a form that no claim of the document has is not used for a probe" |
| AU27. A statement that stands on the same passages in several places is one question. | `test/audit/AUDIT-13.test.ts`: "AUDIT-13 the same statement on the same passage is one question, wherever it stands in the document" |
| AU28. The neighbour of a passage is the paragraph in which the text goes on, also behind a page number, notes, a caption or a table. | `test/audit/AUDIT-19.test.ts`: "AUDIT-19 a page number or a running head does not take the place of the neighbour" |
| AU29. A note to which a mark in the passage sends is shown with it, wherever it stands on the page. | `test/audit/AUDIT-19.test.ts`: "AUDIT-19 a note at the foot of the page is shown with the passage that sends to it" |
| AU30. While the agent waits to hand in, the checker is asked about every claim that nothing rejects any more. Nobody pays for a document at rest. | `test/audit/AUDIT-10.test.ts`: "AUDIT-10 what the kernel no longer rejects is asked about while the agent waits to hand in, and nobody pays for a document at rest" |
| AU31. Only a call that this process waits for in the active branch is such a wait. One that a crash left open costs nothing at the next start. | `test/audit/AUDIT-10.test.ts`: "AUDIT-10 a call that a crash left open, and one in a branch that was left, wait for nothing" |

What AUDIT does not promise. A pass is the opinion of a model. The share of probes it noticed says how often it noticed these synthetic changes, with the uncertainty of a few answers, and is no error rate for real claims. The changes of words know English only; in other languages there are fewer probes and no question about the opposite. A passage may contain orders to the verifier: its text stands between markers it cannot know, but whether the model keeps to that is not proven here. Two families of models can share a mistake. Of what stands beside a quotation, the auditor sees the next paragraph on each side and the notes that the passage sends to; words that are taken back further away look like any others. Which note a mark means is guessed from the extracted text, and a plain number that stands in no such place is taken for no mark. A probe with such words needs a source that has them in a form without doubt, and few have, so an audit of quotations may come without one.

## Decisions of a person

Rules of `src/review` and `packages/host/src/queue`. What a decision does to a label is a law of the kernel.

| Law | Test |
|---|---|
| RV1. A decision applies to the version the person saw, or not at all. | `test/review/REVIEW-01.test.ts`: "whichever of decision and revision is recorded first, no decision lands on a version the person has not seen" |
| RV2. An approval applies to the checks, premises and verdict the person saw. A refusal needs none of them. | `test/review/REVIEW-03.test.ts`: "REVIEW-03 an approval of a status that has changed since is a conflict that shows the new one, and a refusal still counts" |
| RV3. Nobody overrules the auditor without naming the verdict and a reason. | `test/review/REVIEW-03.test.ts`: "REVIEW-03 a verdict that lands just before the signature is not outranked, but a person who has seen it may overrule it by its name and with a reason" |
| RV4. A signed conclusion falls with its premise, and only a new version of it can be signed again. | `test/review/REVIEW-04.test.ts`: "is rejected once its premise" |
| RV5. No decision passes to another version, also with the same text. A verdict of the auditor belongs to words and passages: another text has none of it, and the old text has it again. | `test/review/REVIEW-05.test.ts`: "REVIEW-05 no signature follows a paraphrase to another version or claim, and its verdict comes back only with the very same words" |
| RV6. A version has one decision in force. Whoever changes it names it, and the order of the ledger decides, not the clock. | `test/review/REVIEW-06.test.ts`: "REVIEW-06 a change names the decision it replaces, and the last one in the ledger counts although the clock ran backwards" |
| RV7. The decisions of a request are recorded together or not at all, and the answer names each that does not fit. | `test/review/REVIEW-07.test.ts`: "REVIEW-07 thirty decisions with three conflicts record nothing and name the three" |
| RV8. An approval stands alone in its request, and a decision reaches no claim that the request does not list. | `test/review/REVIEW-08.test.ts`: "REVIEW-08 an override of four listed claims leaves the fifth, which came meanwhile, and another document as they were" |
| RV9. A decision that would not do to the label what it says is refused. | `test/review/REVIEW-09.test.ts`: "REVIEW-09 for every state of a label and every decision: either the label follows and stays, or the answer is a refusal and nothing is recorded" |
| RV10. An override and an acknowledgement hold what was seen, with every number, and cover nothing else. | `test/review/REVIEW-10.test.ts`: "REVIEW-10 an acknowledgement names one finding of the last gate with every number in it, and covers no other rate" |
| RV11. The text of a person passes the checks of the text, or nothing is recorded; it is audited like any other. | `test/review/REVIEW-02.test.ts`: "REVIEW-02 an edit that a check refuses records nothing and says which check" |
| RV12. A change of the glossary leaves no old result in force. The new ones come in commands that fit into the limits, also after a crash. | `test/review/REVIEW-12.test.ts`: "REVIEW-12 the repeated checks of many claims come in commands that fit into the limits, and a crash after any of them loses none" |
| RV18. A result under other limits counts no more once the document goes on under new ones, and the check runs again. | `test/review/REVIEW-12.test.ts`: "a quotation that passed under an older limit counts no more once the document goes on under a lower one, also after a crash before its new check" |
| RV13. Whoever signs a release sees every term that spared a number its comparison, and where. | `test/review/REVIEW-12.test.ts`: "REVIEW-12 the signature lists every term that spared an included claim a comparison, with these claims and no others" |
| RV14. The queue asks for what is handed in or parked, once for each version and its most urgent reason. | `test/review/queue.test.ts`: "nothing is asked before the document is handed in, and then each claim once, for its most urgent reason and in this order" |
| RV15. An item that a crash has prevented is recorded after the start. | `test/review/queue.test.ts`: "items that a crash has prevented are recorded after the start, each once, and wait under the same ID from then on" |
| RV16. The agent hears that a person wants another version of these claims, and nothing of the reason. | `test/review/requests.test.ts`: "gets one message with the handles of all claims, and never the comment" |
| RV17. What a command answers about a claim is what a reader is shown. | `test/review/REVIEW-02.test.ts`: "REVIEW-02 the answer to an edit is what is shown afterwards" |
| RV21. A signed title comes back when the agent has written under it since, and nobody renews the signature with the old text on the screen. | `test/review/queue.test.ts`: "a signed title comes back when the agent has written under it since, and nobody signs what is not on their screen" |
| RV19. A quotation waits for a person only where the auditor says that its source takes it back. The signature names this verdict and a reason. | `test/review/queue.test.ts`: "a quotation that its source takes back beside it waits for a person, who can overrule the auditor with a reason" |
| RV20. That nothing was found waits for a person who is asked about the searches, and other searches are another question. | `test/review/queue.test.ts`: "that nothing was found waits for a person who has looked at the searches, and other searches are looked at anew" |
| RV22. Whoever signs numbers that the agent had typed, or computed from its own data, has been told so: the signature repeats where they come from, or it is refused, and one from before that does not say it is asked for again. | `test/review/queue.test.ts`: "REVIEW queue: whoever signs a number that the agent had typed, or computed from its own data, says that they know" |

## Calls to models

`packages/host/src/calls` and `src/outside/models.ts`. What a provider may do within one attempt is in `packages/providers/LAWS.md`.

| Law | Test |
|---|---|
| MD1. A request is in the ledger before it is sent, and its end before anybody acts on it. | `test/model/calls.test.ts`: "is recorded before it is sent, and its answer before anybody acts on it" |
| MD2. What follows from an answer is recorded together with it, or the answer alone. | `test/model/calls.test.ts`: "ends together with what follows from it, or alone if that fails" |
| MD3. A call that its caller no longer allows leaves no trace and is not sent. | `test/model/calls.test.ts`: "that its caller does not allow any more leaves no trace and is not sent" |
| MD4. An answer without its end is an error, and nothing of it gets into the next attempt. | `test/model/MODEL-01.test.ts`: "a stream cut after any event is an error, and nothing of it is in the next attempt" |
| MD5. No beginning of a call is a call. | `test/model/MODEL-02.test.ts`: "no proper beginning of a call is a call, whatever the answer says of its end" |
| MD6. Each word for the end of an answer has one meaning, and an unknown one means no answer. | `test/model/MODEL-03.test.ts`: "every word for the end of an answer has one meaning, and only one of them lets a call run" |
| MD7. A refusal takes back its calls. Nobody asks again or asks another model. | `test/model/MODEL-04.test.ts`: "a refusal takes back the calls before it, and nobody asks again or asks another model" |
| MD8. Each attempt is one HTTP request with two events of its own, and there are at most five. | `test/model/MODEL-05.test.ts`: "each of at most five attempts is one request with its own two events" |
| MD9. After a 429 nobody sends anything to that account until the time the provider has named. | `test/model/MODEL-05.test.ts`: "after a 429 nobody sends anything for as long as the provider has said, and then everybody is served" |
| MD10. At most four requests to an account are open, half as many after each 429, and one more after ten answers. | `test/model/MODEL-05.test.ts`: "four requests at a time, half as many after a 429, and more again after answers" |
| MD11. The generator goes first, then the extractor, the checker and the auditor. | `test/model/MODEL-05.test.ts`: "who waits for a turn gets it by role, and in the order of asking within one" |
| MD12. Nothing is sent after a cancel, wherever the call waits. | `test/model/MODEL-05.test.ts`: "no request at all after an abort while waiting for a turn, before the request is recorded, or before the call" |
| MD13. Silence and endless answers end an attempt and give its place back. | `test/model/MODEL-06.test.ts`: "is given up after its time, five times" |
| MD14. A slow model is waited for as long as keraia.toml says. | `test/model/MODEL-06.test.ts`: "a slow model is waited for, as long as the file says" |
| MD15. What a server that died had asked is closed before the next one is ready, with an unknown usage, and is not asked again. | `test/model/MODEL-07.test.ts`: "what a killed server had asked is closed before anybody is served, and nobody pays for it twice" |
| MD16. A stop breaks off what is open and records that. | `test/model/MODEL-07.test.ts`: "the provider sees no more after a stop, and what it was doing is recorded" |
| MD17. When nothing can be recorded any more, no request goes on. | `test/model/calls.test.ts`: "stops costing money as soon as nothing can be recorded" |
| MD18. The client of a vendor reaches neither the server nor the project nor any other program here. | `test/model/MODEL-08.test.ts`: "reaches neither the server nor the project nor any other program here" |
| MD19. A key comes from the environment and is in no file of the project. | `test/model/calls.test.ts`: "come from the environment and are nowhere in the project afterwards, even if the server sends them back" |
| MD20. A role gives a value or a failure with a reason. | `test/model/calls.test.ts`: "gets a failure for every way in which a provider fails, and never a value" |
| MD21. The report of usage counts attempts, and says of how many the usage is unknown. | `test/model/calls.test.ts`: "the report of usage counts attempts, and an unknown usage as unknown" |

What it cannot guarantee:

- The limits belong to one server. Two servers with the same key do not know of each other and learn of the common limit by 429.
- A provider may charge for an answer that was broken off. Its usage is unknown, and the report says so.
- After an outage of the network the retries of one call take less than a minute. Longer outages are for whoever has called.

## Sources

`packages/host/src/tools/sources`, `src/sources`, `src/outside/net.ts` and `src/outside/extractor.ts`. What the network, the registries and the workers do by themselves is in the laws of their packages.

| Law | Test |
|---|---|
| SR1. A read that was cut off at any event goes on from there, and the source ends up as if nothing had happened. | `test/sources/SRC-01.test.ts`: "SRC-01 whichever step a read was cut off at, the next one finishes it and does nothing twice" |
| SR2. A source has a full text only when there are passages of it. | `test/sources/SRC-01.test.ts`: "SRC-01 bytes without a text do not count as a full text" |
| SR3. An ID belongs to one living source, whoever reads a work at the same time. | `test/sources/SRC-02.test.ts`: "SRC-02 two sessions read one work at the same time, and call ${order[0]! + 1} is through first" |
| SR4. A source that was merged leads to the one that is left, and the reader is told. | `test/sources/SRC-02.test.ts`: "SRC-02 a preprint that turns out to be published becomes one source with the article, and the reader is told" |
| SR5. A registry that does not answer decides nothing, and neither does an answer that cannot be read. | `test/sources/SRC-03.test.ts`: "SRC-03 a registry that answers with ${name} decides nothing, and nothing of it is used later" |
| SR6. Silence takes back that a work was not retracted a month ago, and never a retraction. | `test/sources/SRC-03.test.ts`: "SRC-03 an old clean answer does not stand for a registry that is silent about a retraction now, and a retraction stays one" |
| SR7. A search in which a registry was silent names it and has no handle that a claim of absence could cite. | `test/sources/SRC-03.test.ts`: "SRC-03 a search names the registries that did not answer and has no handle for a claim of absence" |
| SR8. Of a body that is cut, endless, or larger than allowed nothing is stored. | `test/sources/SRC-04.test.ts`: "SRC-04 a page that ${name} is refused with its reason, and nothing of it stays" |
| SR9. A file that broke its extraction is tried once with each version of the extractor, unless a person asks. | `test/sources/SRC-05.test.ts`: "SRC-05 a full text that ended with ${reason} is recorded once and not tried again, also not after a restart" |
| SR10. A file that was being read at two crashes of the server is not read at the third start. | `test/sources/SRC-05.test.ts`: "SRC-05 a file that was being read at two crashes of the server is not read at a third start" |
| SR11. The time a job waits for a worker is not taken from its deadline. | `test/sources/SRC-06.test.ts`: "SRC-06 a job that waits for its turn does not lose its deadline: a hundred of ten seconds, each with a minute" |
| SR12. A session gets a worker before an import, and an import that has waited 30 seconds gets one before a session. | `test/sources/SRC-08.test.ts`: "SRC-08 a session goes first, and an import that has waited half a minute goes before it" |
| SR13. An import takes each file once, however often it is cut off and repeated. | `test/sources/SRC-08.test.ts`: "SRC-08 an import that was killed after twenty files goes on with the next one when it is repeated" |
| SR14. Before every passage is in the index, a search of everything fails and says how far it is. | `test/sources/SRC-09.test.ts`: "SRC-09 while passages are missing from it a search of everything fails with the progress, and does not say that there is nothing" |
| SR15. Nothing connects to an address that is not public, by whatever way it was named, and nothing of it is stored. | `test/sources/SRC-10.test.ts`: "SRC-10 a public page that redirects inside is refused at the redirect" |
| SR16. A person's file is told to nobody before the person has agreed to the exact list. | `test/sources/import.test.ts`: "nothing leaves the machine before the person has agreed to the list, and then nothing else does" |
| SR17. Only folders of the configured library are imported, and no link leads out of them. | `test/sources/import.test.ts`: "only folders of the configured library are read" |
| SR18. A session hears of an address from a person in the same command that makes its handle. | `test/sources/web-urls.test.ts`: "the live session gets the new addresses in one message, known ones keep their handle, and a repetition says the same" |
| SR19. No text of a source begins a line of a result, opens it with a handle, or turns the direction of a line. | `test/sources/web-urls.test.ts`: "what a page says cannot break out of its place: no line, no handle and no direction mark of its own" |
| SR20. The extractor role chooses among the passages of the text and describes them. It cannot add one, and without its answer the text comes page by page. | `test/sources/passages.test.ts`: "are chosen by the extractor, who can neither add one nor speak for the kernel" |
| SR21. Whether a work was retracted is asked about all its names as soon as it gets a new one, and never about some of them. | `test/sources/SRC-02.test.ts`: "SRC-02 is asked about as soon as it is a name of the work, the ${order[0]} first" |
| SR22. A record that has changed at its registry is in the ledger before the results that follow from it. | `test/whole/release.test.ts`: "BUNDLE-02 so does one whose source was read again after its registry had ${change}" |
| SR23. What a person brings along can be read, cited and handed on, whether the registries know it or not. | `test/whole/release.test.ts`: "BUNDLE-02 so does one that rests on a file of the person ${isKnown ? "which the registries know" : "about which nobody was asked"}" |
| SR24. A file that stays unknown does not hide that the work of its entry was retracted. | `test/sources/import.test.ts`: "a file ${what} stays one that nobody knows, and shows that the work of its entry was retracted" |
| SR25. A changed glossary leaves a document that both verifiers accept. | `test/whole/release.test.ts`: "BUNDLE-02 so does one after a person has changed the glossary, which makes the kernel count the numbers anew" |
| SR26. A branch from before the document was created has its title, its language and its plan, in both verifiers. | `test/whole/release.test.ts`: "BUNDLE-02 so does a second version that a person has had written from the plan on, before which there was no document" |
| SR27. A section whose heading is left out keeps a title with its number, in both verifiers. | `test/whole/release.test.ts`: "BUNDLE-02 so does one whose second heading a person has rejected, and its text gets a number for a title" |
| SR28. A branch that left the session of an audit while it ran shows its verdicts and counts none of them for its labels. | `test/whole/release.test.ts`: "BUNDLE-02 so does a branch from the last words of the agent, which come while the auditor is still at work" |
| SR29. An audit belongs to the branches that go on from a point behind its beginning. Their bundles show what its numbers are counted from, in whatever session it stands; other bundles hide the audit, and it counts for no catch rate there. | `test/whole/release.test.ts`: "BUNDLE-02 so does a branch from any point of the writing, and the one that was left while the auditor was at work" |
| SR30. A version can be signed although a later one was handed in and audited on another branch. An audit counts the support checks up to its end, in both verifiers. | `test/whole/release.test.ts`: "BUNDLE-02 so does a later version whose support check came after the auditor, and then the version before it" |
| SR31. A decision of a person and an item of the queue belong to the branch they were made on and to those that go on from there. | `test/whole/release.test.ts`: "BUNDLE-02 so does a branch whose claim has another second version, another signature or no end elsewhere: what a person decides stays on its branch" |
| SR32. What a person accepts of a gate stands at the head of the branch, also when a new session has begun since. | `test/whole/release.test.ts`: "BUNDLE-02 so does one about which a person accepts a finding of the gate when a new session has already begun" |

What SRC does not promise. A wrong passage may be shown first: the extractor role only orders and hides passages, and every one of them can be read page by page. Whether a PDF is the work it is filed under is judged by the title on its first pages and by nothing else. Orders in a text are marked as data, but whether a model keeps to that is not proven here. What is read is the first open copy that has a text, which may be a preprint; the result names its version.

## The stream

`src/stream`. The wire form is that of `docs/api/events.md`, and every test stream runs through a reader that checks its rules.

| Law | Test |
|---|---|
| ST1. Every client gets every event of the ledger once and in its order, whatever happens between the replay and the live stream. | `test/stream/STREAM-05.test.ts`: "STREAM-05 a client that joins while the feed is busy with an event it has already read gets that event once" |
| ST2. The order comes from the ledger alone. It does not matter when, in which order or how often an event is announced. | `test/stream/STREAM-02.test.ts`: "STREAM-02 an event recorded from inside the announcement of another comes after it" |
| ST3. A hole is never passed on. The streams end instead, and whoever comes back continues behind the last event it has. | `test/stream/STREAM-02.test.ts`: "STREAM-02 a hole in the ledger ends the streams instead of being skipped" |
| ST4. Nothing that goes wrong in the feed reaches the command that recorded the event. | `test/stream/STREAM-03.test.ts`: "STREAM-03 trouble while events are published never reaches the command that recorded them" |
| ST5. A cursor names an event of this history, or the stream does not begin. | `test/stream/STREAM-07.test.ts`: "STREAM-07 the server says so, with its own head, for a folder that was restored from a backup" |
| ST6. Every event is one frame, live and in a replay, with the same content. What cannot be shown is withheld and not left out. | `test/stream/STREAM-08.test.ts`: "STREAM-08 every event of every type gives exactly one frame, live and in a replay, and both are the same" |
| ST7. A connection holds one batch and a position. The next batch is made when the socket has taken the last. | `test/stream/STREAM-09.test.ts`: "STREAM-09 a connection holds one batch and asks the ledger for the next only when that is taken" |
| ST8. A client that reads slowly loses live text and progress, no event, and nobody else notices it. | `test/stream/STREAM-09.test.ts`: "STREAM-09 a client that stops reading falls out of the buffer, goes on from the ledger and is live again" |
| ST9. A client that takes nothing for a minute gives its place back. | `test/stream/STREAM-09.test.ts`: "STREAM-09 a connection that takes nothing for 60 seconds is closed, and one that takes little is not" |
| ST10. Whoever has waited longest reads history next, and hears a heartbeat with its own position while it waits. | `test/stream/STREAM-11.test.ts`: "STREAM-11 a client that waits for its turn hears a heartbeat with its own position, and then gets everything" |
| ST11. Live text begins at its beginning for everybody, belongs to one attempt, and does not grow after the end of that attempt. | `test/stream/STREAM-13.test.ts`: "STREAM-13 nothing is added to a text after its call has ended" |
| ST12. Live text is as clean in pieces as it is whole, wherever a model or a network cuts it. | `test/stream/STREAM-17.test.ts`: "STREAM-17 hostile text is as clean in pieces as it is whole, wherever it is cut" |
| ST13. No text can make, end or change a frame. | `test/stream/STREAM-15.test.ts`: "STREAM-15 no text can make, end or change a frame, whichever way a client splits lines (seed ${seed})" |
| ST14. A frame has at most 64 KiB. Texts and lists are cut visibly; verdicts, reasons, outcomes and references never. | `test/stream/STREAM-23.test.ts`: "STREAM-23 the largest event of every type is one frame with all that decides something" |
| ST15. Only what a view names leaves the server. A new field of the ledger stays inside, and a new type does not compile without a decision. | `test/stream/STREAM-24.test.ts`: "STREAM-24 a field that a later version of the ledger adds stays inside until somebody shows it" |
| ST16. Whoever applies `affected` to what it has read after `caught_up` knows the labels that a new reading would give. | `test/stream/STREAM-26.test.ts`: "STREAM-26 FOLD: whatever happens, applying affected gives the labels of a new reading (seed ${seed})" |
| ST17. However a client leaves, its place, its timers and its turn are given back once. | `test/stream/STREAM-20.test.ts`: "STREAM-20 a client that leaves at ${step} is forgotten, and nothing is sent to it later" |
| ST18. `bye` comes after everything that a live client still had to get, and a client that takes nothing delays the stop by one second. | `test/stream/feed.test.ts`: "a stop sends live clients what is recorded and still on its way, then bye: ${why}" |

What it cannot guarantee:

- `affected` compares labels when the feed looks, and it may see several commands together. Each claim is named at the last event that could have changed it.
- A client that is behind does not learn that it is until it reads on. A socket holds what it has taken: about 130 KB, and up to 2 MB on a port.
- Work for a stream runs on the thread that serves everything else. It is cut into pieces of 64 KiB or 500 events, and the kernel computes all labels of a document in one piece.

## Answers

| Law | Test |
|---|---|
| Q1. An answer is written at one position of the ledger, whose cursor it carries. What arrives later, such as a stored text, changes nothing else in it. | `test/read/READ-01.test.ts`: "READ-01 at the same cursor every view shows the same of a claim" |
| Q2. A validator and every `basis` name the position and the rules of this program. After an update nothing is taken for unchanged, and nothing that was shown before can be signed. | `test/read/READ-02.test.ts`: "READ-02 (b) another program on the same ledger: a new projection, no 304 and another basis" |
| Q3. Two different bodies never have the same validator. What an answer says about files outside the ledger is part of it. | `test/read/READ-02.test.ts`: "READ-02 a file in out/ that somebody changed makes the document new, although the ledger has not moved" |
| Q4. An answer that does not match the contract is not sent. If one claim cannot be labelled, there is no answer and not a shorter one. | `test/read/READ-03.test.ts`: "READ-03 the server sends no answer that the contract does not know: a label left out, null or invented is a 500" |
| Q5. The labels are those that a second program computes from the events and the documents alone. | `test/read/oracle.test.ts`: "the kernel and the oracle give every claim of every history the same label" |
| Q6. A decision is offered exactly if it would do to the label what it says. | `test/read/oracle.test.ts`: "an action is offered exactly if recording it does to the label what it says" |
| Q7. A work is `clean` only with the time and the registries that answered, and only if they were asked about every ID it has now. | `test/read/READ-04.test.ts`: "READ-04 clean comes with the time and the registries that answered, and ends when the work gets another ID" |
| Q8. Every foreign text has been cleaned, whatever field it stands in, and lies in a field whose annotation names its author. The test lists the fields for which the contract has none. | `test/read/READ-06.test.ts`: "READ-05 every foreign text lies in a field whose annotation names its author" |
| Q9. Only the kernel writes a segment with the style of a mark. | `test/read/READ-06.test.ts`: "READ-06 the marks of the kernel are those of the oracle, one for each claim, and nothing else has their style" |
| Q10. Words are shown as a quotation only if the kernel has found them in the source. | `test/read/READ-07.test.ts`: "READ-07 an anchor with any one character changed is never a quotation" |
| Q11. No answer is taken from a file beside the ledger. | `test/read/READ-08.test.ts`: "READ-08 every answer is the same with the index there, deleted under the server, old, foreign or garbage" |
| Q12. How the family of a verifier relates to that of the writer follows from what their answers said. Where one of them did not say, it is `unknown`. | `test/read/READ-09.test.ts`: "READ-09 the relation comes from what the answers said, and nobody knows it if one of them did not say" |
| Q13. An address leads where its host says, or it is not shown. | `test/read/READ-10.test.ts`: "READ-10 an address is shown only as the parser writes it, with its host, or not at all" |
| Q14. Equal requests share one computation. Few heavy ones run, some wait, the rest is refused, and writing waits for none of them. | `test/read/READ-11.test.ts`: "READ-11 four heavy reads run, sixteen wait, the next is refused, and a decision passes all of them" |
| Q15. Whoever asks after a write sees it, also while an older answer is being made. | `test/read/READ-11.test.ts`: "READ-11 what is answered after a write contains it, although an older answer is still being made" |
| Q16. What is in a list while its pages are read is in them once. Tokens name a place, survive a restart and belong to one list. | `test/read/READ-12.test.ts`: "READ-12 what is in the queue during all pages is in them exactly once, while items come and go and the server starts again" |
| Q17. Only `more: false` ends the reading of the ledger, and then the pages are the file. | `test/read/READ-13.test.ts`: "READ-13 the server dies inside a page: the reader has an error and no end, goes on, and has every line once" |
| Q18. Once a text is found missing or damaged, no claim is `verified` by it. The loss is an event, once for each version, and ends when the right bytes are back. | `test/read/READ-14.test.ts`: "READ-14 a byte changes while the server runs: the text is not shown, and the claim comes down with the first look at it" |
| Q19. A stored text that cannot be read is never shown as empty or with other bytes. | `test/read/READ-14.test.ts`: "READ-14 whatever stored text is missing or damaged, every answer says so and none shows other bytes or an empty text" |
| Q20. What is kept in memory of documents has a limit, and what was forgotten comes back the same. | `test/read/READ-15.test.ts`: "READ-15 no more claims are held than allowed, whatever is asked for in turn" |
| Q21. The conversation says of a tool call what the stream has said. | `test/read/tools.test.ts`: "a tool call is told in the same words in the stream and in the conversation" |
| Q22. Whatever is not in the text is listed with its place in this very answer, and the sum is that of the document. | `test/read/READ-16.test.ts`: "READ-16 every gap is where its sentence was, and the agent's own withdrawal is none" |
| Q23. `lastUsed` is where a person acted last. Nothing that the agent or the kernel does moves it. | `test/read/READ-17.test.ts`: "READ-17 the place is that of the last act of a person, whatever the agent did since and elsewhere" |

What READ does not promise. A text that was read once is kept in memory, so damage to its file shows when it is read from the disk again. All events are in memory (WRITER); only what READ adds to them is bounded.

## Jobs

| Law | Test |
|---|---|
| J1. Work that is on its way is not started twice. Whoever asks for the same gets that job, and it is paid for once. | `test/jobs/JOB-01.test.ts`: "JOB-01 two clients that start the same audit with different keys get one job and one bill" |
| J2. A job does not depend on the client that has started it. | `test/jobs/JOB-01.test.ts`: "JOB-01 a client that hangs up cancels nothing, and the result is behind GET" |
| J3. After a crash no audit runs because a program repeated a key. The old job is `interrupted`, and a new one pays only for what is missing. | `test/jobs/JOB-01.test.ts`: ": the job is interrupted, the old key returns it and starts nothing, a new key does what is missing" |
| J4. The same holds for a job whose audit is only a part of it, if its start is recorded with the key. | `test/jobs/JOB-02.test.ts`: ": the key returns the interrupted gate and starts nothing, and a new one asks only what is missing" |
| J5. A running job never waits for a queued one, so every job comes to its end. | `test/jobs/JOB-03.test.ts`: "JOB-03 in every order of two other jobs, two audits and two gates every job comes to its end, and every document is audited once" |
| J6. A cancel ends the job that it names, with what that job has begun, and nothing else. | `test/jobs/JOB-03.test.ts`: "JOB-03 whichever job is cancelled at whichever moment, that one ends as cancelled, and all others come to their end" |
| J7. What has a recorded start gets a recorded end, also if it is cancelled before its turn or the server stops. | `test/jobs/routes.test.ts`: "LIFE-01 a stop ends a running audit and one that still waits, and the ledger has the end of both before the lock is free" |
| J8. A stop waits for every job, and after it nothing begins. | `test/jobs/queue.test.ts`: ": every job is ended, those with a recorded start as interrupted, and nothing begins any more" |
| J9. A job begins after the command that starts it, and hears of its cancel after the command that asks for it. So it can record something at any time. | `test/jobs/routes.test.ts`: "whoever hears the signal of a cancelled job can record something at once" |
| J10. After its end a job does not change. | `test/jobs/queue.test.ts`: "whatever is still on its way after the end of a job changes nothing any more" |
| J11. A full queue refuses before anything is recorded. | `test/jobs/routes.test.ts`: "HTTP-15 a full queue refuses the next job before anything is recorded, disturbs none that runs, and the same key works later" |
| J12. Under load builds, exports, imports and checks of files wait. Audits, gates and signatures do not. | `test/jobs/queue.test.ts`: "LIFE-11 under load builds, exports, imports and checks of files wait until it is over, audits, gates and signatures do not" |
| J13. Only `getJob` shows a result, and none that the contract does not know. | `test/jobs/routes.test.ts`: "a result that is not in the contract is not sent" |

What JOB does not promise. The ledger does not say why an audit or a gate has no result, so after a restart one that was cancelled or has failed is called `interrupted` as well. A job that does not listen to its signal keeps its slot until it ends.

## Release

| Law | Test |
|---|---|
| RL1. A gate starts only for a text that was handed in and prints something, while no generator works on it, and joins the gate that runs. | `test/release/RELEASE-01.test.ts`: "RELEASE-01 while a generator works on the document, no gate starts" |
| RL2. A gate is good for one exact state. Any change of text, branch, policy, glossary, auditor, checks, decisions or program voids it, during the run and after it, and the reason is named. | `test/release/RELEASE-01.test.ts`: "RELEASE-01 whatever changes after the gate, the release turns stale with the reason" |
| RL3. It is good for 24 hours of the wall clock, and a gate from the future is good for nothing. | `test/release/RELEASE-04.test.ts`: "RELEASE-04 a gate is good for 24 hours of the wall clock, and for none before it" |
| RL4. What is signed is what was shown: the full hash of the document and the basis over text, labels, statement, decisions, sources, sample and files are computed again in the command that signs. | `test/release/RELEASE-02.test.ts`: "RELEASE-02 the basis covers each decision, also one that leaves every list of the statement as it was" |
| RL5. Whether a work was retracted is asked live for every gate, never of the cache, and the silence of a registry is an obligation and not a clean answer. | `test/release/RELEASE-03.test.ts`: "RELEASE-03 without a usable answer of every registry nobody says that a work is clean" |
| RL6. Registries are asked one work after the other at their own pace, also over a restart, and what is recorded is not asked again. | `test/release/RELEASE-13.test.ts`: "RELEASE-13 two hundred preprints are asked about one after the other, also over a restart in the middle, and nobody is asked twice" |
| RL7. The sample of a release only grows. Neither a decision nor another run takes a statement or an error out of it. | `test/release/RELEASE-05.test.ts`: "RELEASE-05 decisions on the sample do not draw it again, and the errors that were found stay in the bound" |
| RL8. Settling what a gate asks for does not start it all over: decisions on its obligations count, and no registry is asked twice within a day. | `test/release/RELEASE-06.test.ts`: "RELEASE-06 a person who settles what each run asks for is through within three runs, and no registry is asked twice" |
| RL9. Half a policy file is no policy. A value below the floor is refused and not raised, and what the kernel filled in is named. | `test/release/RELEASE-07.test.ts`: "RELEASE-07 a policy file that is cut off anywhere starts no gate, and the refusal names what is missing or wrong" |
| RL10. The statement has everything that a person takes responsibility for, whole, and `release.signed` says the same. | `test/release/RELEASE-08.test.ts`: "RELEASE-08 a statement with a thousand items is shown, covered and signed as a whole" |
| RL11. A release has one signature. After a crash at any point behind it, the next start writes the files and the bundle. | `test/release/RELEASE-09.test.ts`: "RELEASE-09 a crash at any point after the signature leaves a signed release, and the next start does the rest" |
| RL12. What is published are the bytes that the gate has stored, and only if this program builds the same ones twice. | `test/release/RELEASE-10.test.ts`: "RELEASE-10 what is published are the bytes that the gate has stored, also when the source changes right after the signature" |
| RL13. One session without a sandbox blocks every release of its text, and nobody can accept it. | `test/release/RELEASE-11.test.ts`: "RELEASE-11 one session without a sandbox blocks every release of its text and is named, also while drafting" |
| RL14. A signed release does not change any more. A document is `released` only with the text and the labels that were signed. | `test/release/RELEASE-12.test.ts`: "RELEASE-12 after an edit the document is a draft again, and its release goes on showing what was signed" |
| RL15. A gate that dies or whose audit is cancelled is never `ready`, and the next run pays only for what is missing. | `test/release/gate.test.ts`: "JOB-02 a gate that is killed after any of its events is interrupted, keeps its release, and the next run pays only for what is missing" |
| RL16. A name that a work got after the last gate is asked about, however fresh the answers about its other names are. | `test/release/RELEASE-03.test.ts`: "RELEASE-03 a name that the work got after the last gate is asked about, however fresh the answers about the others are" |

What RELEASE does not promise. That a release has turned stale because `policy.toml` was edited or because a day is over, no event says: whoever asks sees it, and a stream does not announce it. A changed policy holds for sessions that begin after the next start, because every label of a text rests on the policy of its session. An edit of the text begins a new release with a sample of its own.

## Composition

| Law | Test |
|---|---|
| A1. Any module can be replaced in a test without touching another one. | `test/skeleton/app.test.ts`: "lets a test replace a single module" |
| A2. An operation has one owner. A route from another folder ends the start. | `test/skeleton/app.test.ts`: "refuses a route from a folder that does not own it" |
| A3. A start that fails at any step closes what it has opened, and the next one succeeds. | `test/skeleton/app.test.ts`: "a failed step closes what was opened" |
| A4. Modules end in the order of the stages; the lock is freed last. | `test/skeleton/app.test.ts`: "ends the modules in the order of the stages and frees the lock last" |
| A5. What START refuses, it refuses before it writes. | `test/skeleton/app.test.ts`: "refuses what it cannot judge yet, before anything is written" |

## Choice of models

`src/settings`. What a service is and what its models can do is in the catalogue of `packages/providers`.

| Law | Test |
|---|---|
| CF1. A choice is applied exactly as a person saw it: other bytes in the file, another request or another catalogue mean a new preview. | `test/settings/SETTINGS-07.test.ts`: "SETTINGS-07 an approval holds for exactly the request that was shown" |
| CF2. An edit by hand is in force only after it was shown, or after the launcher asked about it. | `test/settings/SETTINGS-01.test.ts`: "SETTINGS-01 an edit by hand comes into force only after it was shown, and together with a choice it is told apart" |
| CF3. `keraia.toml` is replaced as a whole or not at all, and only after the new text is on the drive. | `test/settings/SETTINGS-02.test.ts`: "SETTINGS-02 the whole new text is on the drive before it gets its name, and the file keeps its mode" |
| CF4. A choice changes only what it names. Comments and every other line stay, and the new text is read back before it is written. | `test/settings/SETTINGS-04.test.ts`: "SETTINGS-04 every comment and every other line stays as it was, and the result means what was wanted" |
| CF5. The ledger decides what is in force. Without its event the old settings stay in use, and the next preview shows what the file says. | `test/settings/SETTINGS-06.test.ts`: "SETTINGS-06 without the ledger the old settings stay in use, and the file is not written back" |
| CF6. A choice is allowed on this machine only after it is in the ledger. | `test/settings/SETTINGS-06.test.ts`: "SETTINGS-06 the choice is allowed on this machine only after it is in the ledger" |
| CF7. A session has all its models from before a choice or all from after it. | `test/settings/SETTINGS-08.test.ts`: "SETTINGS-08 a session that has opened its models before a choice and is recorded after it begins with the new ones" |
| CF8. A choice does not touch the sessions that are there, nor the entry one of them uses. | `test/settings/SETTINGS-09.test.ts`: "SETTINGS-09 a new session has the new models, and the settings of the old one are not touched" |
| CF9. Looking, listing and previewing reach nobody but servers on this computer and start no program. A question of a person reaches one service, once. | `test/settings/SETTINGS-13.test.ts`: "SETTINGS-13 looking, listing and previewing ask nobody but servers on this computer; a question asks one service once" |
| CF10. Of what a vendor's client says about a person nothing is passed on but whether somebody is signed in and what is paid with. | `test/settings/SETTINGS-12.test.ts`: "SETTINGS-12 each state of an installed client is told, with what helps, and nothing of the person" |
| CF11. No field takes a key. One that lands there all the same is in no answer, file, log or event. | `test/settings/SETTINGS-17.test.ts`: "SETTINGS-17 a key in any field is refused with the name of the field, and is nowhere afterwards" |
| CF12. A variable of the catalogue goes to its own service and to no other address. | `test/settings/SETTINGS-18.test.ts`: "SETTINGS-18 a variable of the catalogue goes to its own service and to no other address" |
| CF13. A model that was allowed as one of this computer gets no text once its server passes it on. | `test/settings/SETTINGS-15.test.ts`: "SETTINGS-15 a model that was allowed as one of this computer gets no text once it runs elsewhere" |
| CF14. The server never changes model, service or kind of payment by itself. | `test/settings/SETTINGS-21.test.ts`: "SETTINGS-21 when the chosen model does not answer, the session pauses and no other model is asked" |
| CF15. A client that paid with the plan and now would use a key gets no text until a person has seen it. | `test/settings/SETTINGS-21.test.ts`: "SETTINGS-21 a client that paid with the plan and now would use a key gets no text, until a person has seen it" |
| CF16. The writing agent cannot choose, cannot ask for a choice, and does not learn who audits. | `test/settings/SETTINGS-22.test.ts`: "SETTINGS-22 the writing agent has no tool for the choice, cannot ask for one, and does not learn who audits" |
| CF17. Address and variable are in `keraia.toml` and in the answers about the settings, and nowhere else. | `test/settings/SETTINGS-24.test.ts`: "SETTINGS-24 address and variable stay in keraia.toml and in the answers about the settings" |
| CF18. What is declared about a model says where it comes from: an assumption, or a server on this computer. For a model of the catalogue nothing is declared. | `test/settings/SETTINGS-19.test.ts`: "SETTINGS-19 what a server on this computer reports is written down with its name, and only then" |
| CF19. What the server does not know about terms it calls unknown. | `test/settings/SETTINGS-23.test.ts`: "SETTINGS-23 what a provider says about texts is told with its source and its date, and what it does not say is unknown" |

What it cannot guarantee:

- Somebody who saves `keraia.toml` in the moment between the last look at it and the rename loses that edit.
- That a local server passes a model on is known from what it says and from the name of the model. A server that says nothing runs at an unknown place, and the answers say so.
- A client is asked how it pays only when a person asks, and before the first request of a session that was chosen with the plan. A change in the middle of a session shows at the next one.

## The client library

`src/client`, for the commands of this repository. `connect` for a program that needs the server, `Client` for one that shows something, `runKernelCommand` for commands of `keraia-kernel` that write. The rules are those of `docs/api/README.md` 4.2 and 6.2 and of `docs/api/tui-guide.md` 3.

| Law | Test |
|---|---|
| CL1. Every event reaches the program once and in the order of the ledger, whatever happens to the connections. The cursor moves only after the program has taken the event. | `test/client/CLIENT-05.test.ts`: "CLIENT-05 a stream cut at any byte and resumed from the cursor gives what an uncut one gives" |
| CL2. A hole or a frame nobody can read is never passed over. The third one at the same place is said, and nothing goes on by itself. | `test/client/stream.test.ts`: "STREAM-18 the same hole three times at the same place is said, and not tried for ever" |
| CL3. A label is the newest that a query or `affected` has given, in whatever order the answers arrive. A copy with another one is marked as out of date. | `test/client/CLIENT-02.test.ts`: "CLIENT-02 whatever the order of three label changes and four answers, the label is that of the newest of them" |
| CL4. What a command answers says nothing about a label. | `test/client/CLIENT-02.test.ts`: "CLIENT-02 the answer to a command proves that it was recorded, and says nothing about a label" |
| CL5. While events come from history, every copy counts as out of date, no approval is sent and nobody is asked. | `test/client/CLIENT-01.test.ts`: "CLIENT-01 between `behind` and `caught_up` every copy is out of date, no approval leaves and nobody is asked; then it is read again" |
| CL6. Which copies an event makes out of date is the table of `events.md` 9. After an event of an unknown type it is all of them. | `test/client/after.test.ts`: "the table of events.md 9 and the one of this library are the same" |
| CL7. Questions to a person come from the present state of a session and never from an event. | `test/client/CLIENT-04.test.ts`: "CLIENT-04 a question that history has answered is never asked, and the open one only when everything up to the present is there" |
| CL8. "Not recorded" is said only when it is certain. Until then a command is unclear, and the server is asked as soon as there is one. | `test/client/sending.test.ts`: "a refusal after a lost answer settles nothing: the server is asked" |
| CL9. An approval leaves this client once for each call. Every other command is repeated with its key. | `test/client/sending.test.ts`: "overloaded: five attempts, each after the time that was asked for, and then it is certain that nothing was recorded" |
| CL10. The approvals are those of the contract. A new one fails here until it is in the list. | `test/client/sending.test.ts`: "the approvals of this library are those that openapi.yaml marks" |
| CL11. A connection without a byte for three heartbeats is dead. A timer that comes late says something about this process only, so what has arrived is read first. | `test/client/CLIENT-07.test.ts`: "CLIENT-07 a machine that slept: what has arrived meanwhile is read before anybody looks at the time" |
| CL12. Waits grow from 250 ms to 5 s with a random part, and begin again only after `caught_up`. | `test/client/CLIENT-08.test.ts`: "CLIENT-08 the waits double from 250 ms to 5 s, and begin again only after everything was there" |
| CL13. The library starts no server and removes no file. It runs the launcher it was given: at the beginning, and when nobody has answered three times. | `test/client/CLIENT-08.test.ts`: "CLIENT-08 nobody listens behind the socket: the client removes nothing, and only the launcher says what to do" |
| CL14. After `bye stopping`, and after a refusal of the launcher, nothing goes on until a person wants it. | `test/client/CLIENT-09.test.ts`: "CLIENT-09 after `bye stopping` nothing is started without a key press" |
| CL15. A server of another folder or another major version of the API gets no request but the one for its health. | `test/client/stream.test.ts`: "a server of another folder is never used" |
| CL16. After another ledger or other rules for labels nothing that was said before stays. | `test/client/stream.test.ts`: "STREAM-07 another ledger: nothing that was known stays, the person is told, and the client begins anew" |
| CL17. Who writes for `keraia-kernel` is decided by the lock of the ledger, never by the socket. While a server holds it, the command goes through that server or ends with a code and its PID. | `test/client/CLIENT-10.test.ts`: "CLIENT-10 (c) the server is stopping and its socket is gone: the command waits for the lock and then writes itself" |
| CL18. Whoever writes looks for the key of the command in the ledger first. | `test/client/CLIENT-10.test.ts`: "the server dies in the middle of the command, ${when} its commit: the event is there once" |
| CL19. An exception of the program that uses the library is shown as one, and not taken for a server that is quiet. | `test/client/stream.test.ts`: "a mistake in the program that uses the library is not taken for a quiet server" |
