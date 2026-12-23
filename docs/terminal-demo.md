# Review a draft in the terminal

Compare the agent's claim with a paper, ask for a revision and see which conclusion needs another look.

This is a scripted session with fictional papers. Follow the steps in order. Once installed, the demo runs locally without model calls, API keys or registry requests.

## Start the demo

Run from the project root with Bun 1.4 or later on macOS or Linux.

```sh
bun install --frozen-lockfile --ignore-scripts
sh docs/terminal-demo.sh
```

The [launcher](terminal-demo.sh) starts a [local simulation](api/examples/README.md#the-mock) in a temporary project. Press `q` outside a text field to quit. Each run starts fresh.

Use a 120 × 40 terminal for a side-by-side view. On smaller screens, press Page Down to read each item in full.

## Find the mistake

1. Press Enter to keep the example models. Press `n`, type `retrieval-grounding` and press Enter.
2. Press `i`, enter the following question and press Enter.

   > How does retrieval grounding affect unsupported statements in question answering?

3. In the plan, press `f`, then Ctrl+U. Type `2022` and press Enter. Read the plan, then press `p` and Enter.
4. When the status shows **3 to review**, press `2` for the document. Two sentences have been left out. Press `3` for the queue and Enter to open the two items without a source. In this simulation, press `s` for each item and Enter to record both decisions.
5. Open the rejected sentence with Enter if needed. Read the line after the cited passage on page 7. The study compared **answers** of different lengths. The draft makes a claim about **questions**. Press `r` and Enter to send it back.

## Check what changed

When the revision arrives, open **Conclusion**. Both supporting statements have passed a model check. The conclusion still needs a person to decide whether it follows. If a check changes as you read, press `l` to reload the item. Keraia [won't record an approval based on an outdated screen](api/README.md#63-the-claim-changed-while-the-human-was-reading).

To follow the recorded reviewer, press `s` and Enter for the conclusion, then again for the revised sentence. Open each item with Enter if needed. Read to the end before deciding.

<details>
<summary>Finish the simulated release</summary>

Press `5`, then `g` and Enter. Open the sample with Enter. Review the passage without seeing the model's verdict, then press `s` and Enter.

Run the checks again with `g` and Enter. Read the statement to the end with Page Down. Press `s`, type the displayed signing code without spaces and press Enter.

The recorded server returns a bundle path and hash. It does not sign a real manuscript or write an archive.

</details>

[Back to Keraia](../README.md) · [Recorded session](api/examples/README.md) · [Keyboard test](../packages/tui/test/story.test.ts)
