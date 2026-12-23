# Laws of the kernel

Each law holds on Bun and on Node, and names the test that proves it. A test in `tools/architecture.test.ts` checks that every test named here exists.

## Canonical JSON and hashes

| Law | Test |
|---|---|
| J1. A value has one canonical form, independent of key order, and reading it back gives the same value. | `test/core/jcs.test.ts`: "property: parse(jcs(x)) equals x, and jcs is a fixed point" |
| J2. Keys and strings are written as RFC 8785 says. | `test/core/jcs.test.ts`: "sorts keys by UTF-16 code units (RFC 8785, 3.2.3)" |
| J3. What has no exact form is refused: floats, unsafe integers, lone surrogates, `undefined`, anything but plain objects and dense arrays. | `test/core/jcs.test.ts`: "refuses everything that has no single exact form" |

## Blobs

| Law | Test |
|---|---|
| B1. The kernel computes the hash itself, and bytes that do not match it are never returned. | `test/core/blobs.test.ts`: "a damaged or missing blob is an error on read, never data" |
| B2. A blob appears whole or not at all, and is not rewritten. | `test/core/blobs.test.ts`: "leaves no temporary files behind and does not rewrite an existing blob" |
| B3. A reference to source text names its sources. | `test/core/blobs.test.ts`: "source text without a source is refused" |

## Ledger

| Law | Test |
|---|---|
| L1. Every line is the canonical form of a valid event that continues the hash chain. | `test/core/ledger.test.ts`: "each line is the JCS of an event whose hash covers everything else" |
| L2. A ledger with any changed byte does not load. | `test/core/ledger.test.ts`: "any changed byte" |
| L3. A ledger with a dropped, repeated or swapped line does not load, also when the last line is missing. | `test/core/ledger.test.ts`: "any dropped, duplicated or swapped line, the last one included" |
| L4. An event is visible only after it is synced to disk. | `test/core/ledger.test.ts`: "nothing is visible before fsync returns" |
| L5. An acknowledged event survives the death of the process. | `test/core/lock.test.ts`: "SIGKILL during appends: every event whose append returned is in the ledger" |
| L6. After a failed write nothing more is accepted. | `test/core/ledger.test.ts`: "after a failed write or fsync the ledger accepts nothing more" |
| L7. An invalid event is refused together with its batch. | `test/core/ledger.test.ts`: "an invalid event leaves the ledger as it was, and so does its whole batch" |
| L8. Recovery removes only an incomplete last line, and records its hash and length. | `test/core/ledger.test.ts`: "cuts a torn last line, records what was cut, and nothing else" |
| L9. One writer at a time. | `test/core/lock.test.ts`: "a second open fails while the first is alive, in this process and in another" |
| L10. The lock of a dead owner is taken over by at most one process, and the ledger records it. | `test/core/lock.test.ts`: "of many processes racing for a stale lock exactly one wins" |
| L11. An owner that lost its lock, or whose file was changed by others, stops writing. | `test/core/lock.test.ts`: "an owner whose lock was taken away stops writing" |
| L12. A recorded event cannot be changed in memory. | `test/core/ledger.test.ts`: "a recorded event is independent of the caller's object and cannot be changed" |

## Handles

| Law | Test |
|---|---|
| H1. A handle is never drawn twice in a project. | `test/core/ids.test.ts`: "property: never repeats, even when the random source keeps returning old values" |
| H2. A handle has one meaning. | `test/core/ids.test.ts`: "the index keeps every issue of a handle and refuses a second meaning" |

## XML

| Law | Test |
|---|---|
| X1. Input is read as XML 1.0 in UTF-8 or refused; there are no document types and no entities besides the five predefined ones. | `test/core/xml.test.ts`: "property: a written tree reads back the same" |
| X2. Hostile input ends in an error, within the limits on size and depth. | `test/core/xml.test.ts`: "property: damaged input is refused or read, never crashes and never hangs" |

## Network

| Law | Test |
|---|---|
| N1. Only public addresses are contacted; the exception is an origin from the user's configuration. | `test/net/address.test.ts`: "property: IPv4 agrees with an independent block list, near every boundary too" |
| N2. The connection goes to the address that was checked. | `test/net/transport.test.ts`: "connects to the given address and names the host of the URL" |
| N3. Every redirect passes the same guard. | `test/net/fetch.test.ts`: "every redirect hop is checked again" |
| N4. Certificates are checked against the host of the URL, whatever the environment says. | `test/net/transport.test.ts`: "checks the certificate against the host of the URL, not against the address" |
| N5. "Not found" is said only when the server said it. Every other failure is `undetermined` with a reason. | `test/net/fetch.test.ts`: "every other failure is undetermined, with its reason and never as not_found" |
| N6. Private parameters and headers are not in any record, blob or cache entry. | `test/net/fetch.test.ts`: "are sent and never recorded, also when a redirect repeats them" |
| N7. Offline, nothing is sent and nothing is looked up. | `test/net/fetch.test.ts`: "offline: the cache or nothing" |
| N8. Size, time and the number of redirects and retries are bounded. | `test/net/fetch.test.ts`: "size limit counts received bytes, declared or not" |

## Project

| Law | Test |
|---|---|
| P1. No private field of the configuration reaches the ledger. | `test/project/settings.test.ts`: "no field marked private in the schema leaves a trace in the recorded form" |
| P2. No policy weakens the release rules built into the kernel. | `test/project/settings.test.ts`: "property: no valid policy weakens the floor" |
| P3. A project with a damaged ledger or invalid settings does not open and is left unchanged. | `test/project/project.test.ts`: "an invalid file leaves the project closed, unlocked and unchanged" |

## Architecture

| Law | Test |
|---|---|
| A1. Packages import only what their layer allows; network access is in `kernel/net` and `providers`, processes are started in `workers` and CLI providers. | `../../tools/architecture.test.ts`: "every source file keeps to its layer" |
| A2. The kernel has at most 8000 lines. | `../../tools/architecture.test.ts`: "the kernel stays within" |

## What these laws do not cover

- **A forged ledger.** The kernel holds no secret. Whoever can write to `.keraia/` can build a new, valid chain with a matching head. The sandbox has to keep agents out, and a bundle says so.
- **Power loss on macOS under Bun.** `fsync` hands the data to the drive; Node also asks the drive to empty its cache, Bun does not appear to. After a power loss acknowledged events could be missing, and the ledger then refuses to load as `truncated`.
- **Other machines.** The lock protects against processes of one machine. A project folder must not be opened on two machines through a shared or synchronized folder. If it happens, a writer notices changes to the file before it appends, and a forked chain does not load.
- **A recycled PID on macOS.** The start time of another process is not available without running a program. A stale lock whose PID is in use again, without a reboot in between, is reported as held; the file `ledger.lock` has to be removed by hand.
