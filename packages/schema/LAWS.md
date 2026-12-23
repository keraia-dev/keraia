# Laws of the schema package

| Law | Test |
|---|---|
| S1. The event catalogue is that of spec 6.5 plus `bibliography.recorded` and `release.started`. | `test/events.test.ts`: "has exactly the types of spec 6.5 plus the two that EVENTS.md adds" |
| S5. An acknowledgement holds the obligation as the person saw it, and a signature names the build it covers. | `test/events.test.ts`: "an acknowledgement holds the obligation as it was seen, not only its code" |
| S6. Whoever signs against the auditor names the verdict and gives a reason. | `test/events.test.ts`: "whoever signs against the auditor names the verdict and says why, and nobody else does" |
| S7. The statement under a release has a place for every kind of decision that changes a label or removes an obligation. | `test/events.test.ts`: "a signature under a release shows every decision that changed a label or removed an obligation" |
| S2. No object in an event accepts an unknown property. | `test/events.test.ts`: "no object anywhere in a payload accepts an unknown property" |
| S3. A verdict other than `pass` has a reason from a closed list. | `test/events.test.ts`: "a verdict other than pass always names a reason, and pass never does" |
| S4. The files in `schema/` are what the generator writes. | `test/generate.test.ts`: "schema/ is exactly what the generator writes" |
| S8. `head.json` of a draft has no place for a signature, and that of a release does not do without one. | `test/bundle.test.ts`: "head.json of a draft has no place for a release, and that of a release does not do without one" |
| S9. An answer of `verify` without a verdict cannot be read as one with a verdict. | `test/bundle.test.ts`: "an answer without a verdict cannot be read as one" |
| S10. The words of a version of the promises never change. | `test/bundle.test.ts`: "the words of guarantees@1 never change" |
| S11. A question of another model names the call that asked it, and no other input does. | `test/events.test.ts`: "a question of another model names the call that asked it, and no other input does" |
| S12. A request that nobody released is counted, with an answer and without. | `test/events.test.ts`: "requests that a client sent by itself are counted from one, with an answer and without" |
| S13. A colleague that nobody has named leaves no trace, and every other role is always there. | `test/events.test.ts`: "a colleague that was never named is absent, and the other roles are always there" |
