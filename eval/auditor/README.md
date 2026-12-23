# Choosing an auditor

An auditor decides whether a passage supports a claim, and nothing in Keraia can check that decision. So before you name one in `[roles]`, find out how much it notices. This runner asks a model about statements of which the truth is known and prints four things: the share of wrong statements it notices, the share of right ones it refuses, what the answers cost, and how long they take.

```sh
bun eval/auditor/run.ts --dry                              # how many questions, and what the input costs; asks nothing
bun eval/auditor/run.ts --out ~/auditors                   # the auditor that Keraia proposes, today google/gemini-helium; needs GEMINI_API_KEY
bun eval/auditor/run.ts <service>/<model> --out ~/auditors # any other model, with the key of its service
bun eval/auditor/run.ts --project <folder> [name]          # an entry of [models] in its keraia.toml, or the auditor under [roles]
bun eval/auditor/run.ts minicheck                          # the small model on this machine; KERAIA_CHECKER_MODEL names its folder
bun eval/auditor/run.ts --show ~/auditors/*.jsonl          # earlier runs side by side
```

`--budget 5` asks no more once 5 US dollars are spent. `--each 5 --only scope,padding` asks less. With `--out` every answer is written down at once, and the next run with the same folder asks only what is missing. The exit code is 0 if every question was answered, 1 if not, and 2 for a mistake in the command.

No model has been measured yet, so there are no figures here. That a model is proposed is no result of this runner.

## What is asked

There are 20 wrong statements for each of 17 kinds of error, made by the same functions that make the probes of an audit (`packages/host/src/verify`), and 20 misreadings written by hand (`hand.ts`). Beside each stands a right statement of the same look. The papers are invented (`material.ts`), so no model knows them and nothing private is sent. The request is that of an audit: the same instructions, the same form, the same reading of the answer, four at a time.

## How to read the figures

- **noticed**: the auditor rejected the wrong statement. **let pass**: a document would have shown it as verified. **no verdict**: it said that it cannot tell, or its answer could not be used. Then a person has to look.
- **95% interval**: 20 of 20 means that at least 83% of such errors are noticed, not that all are. Two models whose intervals overlap may be equally good.
- **right ones refused**: an auditor that refuses everything notices everything. Look at both numbers.
- **misread by hand** is counted apart. Every word there comes from the passage, and only the meaning is wrong.
- Questions without an answer, because the provider failed or another model answered, count nowhere.

## What the figures do not say

- The texts are short and in simple English. What a model misses here, it will hardly notice in a real paper. That it notices something here does not mean the reverse.
- Every kind has the same weight in "All of these". An audit draws the kinds that a document allows, so its own share can differ. `probes.min_catch_rate` in `policy.toml` is compared with the share of the audits, not with this one.
- Claude models wrote the set. One that did not know the answers then read all of it: it disagreed with none, and the eight statements it was unsure about were reworded. So a Claude model may find the set easier than others do. Keep that in mind when you compare it with them.
- Some papers give two statements of one kind, so the answers are not fully independent of each other.
- The vendor may change the model behind a name. The file of answers says which one answered, and on which day.

## Changing it

```sh
bun test eval/auditor/test
node_modules/.bin/tsc -p eval/auditor/tsconfig.json
```

Another wording of the instructions in `packages/host/src/verify/prompt.ts` makes another auditor: answers to the old one are refused in the same folder, and the figures have to be measured again.
