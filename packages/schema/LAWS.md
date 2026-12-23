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
