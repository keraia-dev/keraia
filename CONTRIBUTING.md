# Contributing

For anything larger than a small fix, please open an issue first.

## Checks

You need Bun 1.4 or later, Node 24 or later and [uv](https://docs.astral.sh/uv/).

```sh
bun install --frozen-lockfile --ignore-scripts
(cd py && uv sync --frozen)

bun run typecheck
bun run lint:arch                  # which package may use what, license headers
bun run test
bun run test:node                  # schema, kernel and audit have to run on Node as well
(cd tools/api-contract && bun install --frozen-lockfile --ignore-scripts && bun run check)
```

A new rule or a fixed defect comes with a test. A test that proves a law is named in the `LAWS.md` of its package. A new code file begins with the license line of its neighbours.

## Terms

Keraia is licensed under the GNU AGPL, version 3; some folders have another license, see [NOTICE](NOTICE). The copyright holder is Третьяков Дмитрий Максимович.

By contributing you agree to this:

1. **You keep the copyright** in your contribution.
2. **You give the copyright holder of Keraia a right to it** that is perpetual, worldwide, irrevocable and free of charge: to use, copy, change and pass on your contribution, to sublicense it, and to license it under other terms as well, also terms that are not open source.
3. **Patents.** You give the copyright holder, and everybody who receives Keraia, a perpetual, worldwide, irrevocable and free license under those patent claims of yours that your contribution infringes, alone or together with Keraia. It covers making, using, selling, offering and importing Keraia.
4. **It is your own work**, and you have the right to give it on these terms. If your employer has rights in it, you have their permission. If a part comes from somebody else, you say so in the pull request and name its license.
5. You give it as it is, without a warranty.

To agree, write this sentence in your pull request:

> This contribution is my own work, and I agree to the terms in CONTRIBUTING.md.
