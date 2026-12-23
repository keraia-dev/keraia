# Laws of the schema package

| Law | Test |
|---|---|
| S1. The event catalogue is that of spec 6.5 plus `bibliography.recorded`. | `test/events.test.ts`: "has exactly the types of spec 6.5 plus bibliography.recorded" |
| S2. No object in an event accepts an unknown property. | `test/events.test.ts`: "no object anywhere in a payload accepts an unknown property" |
| S3. A verdict other than `pass` has a reason from a closed list. | `test/events.test.ts`: "a verdict other than pass always names a reason, and pass never does" |
| S4. The files in `schema/` are what the generator writes. | `test/generate.test.ts`: "schema/ is exactly what the generator writes" |
