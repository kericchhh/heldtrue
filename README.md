# heldtrue

Keeps the promises your code makes, whichever agent edits it.

You state a promise in plain English and link the evidence for it: a boundary, a test, a proof or a list of files that must stay unchanged. `heldtrue` tells you, and your agent, whether each promise still holds.

**Status:** early development, not published yet.

## Commands

| Command                                   | What it does                                                                 |
| ----------------------------------------- | ---------------------------------------------------------------------------- |
| `check`                                   | Checks the evidence for every rule in `rules.toml`.                          |
| `check --since <ref>`                     | Also asks for approval of weakened rules, changed tests and protected files. |
| `request <rule> --since <ref> --reason …` | Asks the user to approve a change. Approves nothing.                         |
| `review --since <ref>`                    | Where the user approves or rejects, in a terminal.                           |
| `explain <rule>`                          | Shows one rule and its status.                                               |

To stop weakened rules from reaching `main`, see [running heldtrue in CI](docs/ci.md). It needs branch protection.

## Linked tests

`check` runs each linked test file twice with the runner it uses:

- **Vitest 5** or **Jest 30**, when the file imports `vitest` or the nearest `package.json` lists the runner.
- **`node:test`**, when the file has an `import` of `node:test`. Nothing needs installing. A file that loads it with `require` is not recognised, and custom loader flags are only used if they are in `NODE_OPTIONS`. Nothing is checked while `NODE_OPTIONS` filters tests, for example with `--test-skip-pattern`.

When every link to a file has a `#name`, only the named tests and their hooks run. One link without a `#name` runs the whole file. A `testNamePattern` in the Vitest or Jest config is used instead of the names, and a named test that it leaves out counts as skipped.

- Failures in tests that no rule links to, and in hooks that only those tests use, do not affect a rule. Link the whole file to cover all of its tests.
- The other tests do not run first, so a named test that depends on what they leave behind can give another result than a run of the whole file. To reproduce a failure, run the file with `-t "<name>"` in Vitest and Jest, or `--test-name-pattern="<name>"` in `node:test`. The name is a regular expression, and a path like `a > b` is written `a b` for Jest and `node:test`.
- In Vitest and `node:test`, an error thrown after a test has ended can be missed, because the file may finish first.

These rules are only for `node:test`:

- The whole file also runs when it does not spell out the named test's title, when another test may start a subtest with that name, or when heldtrue cannot parse the file.
- A failing subtest with the linked name is missed when the file also has a test with that name, and the subtest is started from another file, or by a renamed `test` function with a computed title.

## Development

```sh
npm install
npm test
npm run verify
```

`npm run verify` runs every CI check except the `heldtrue` workflow, and needs Docker for the security scans.

## License

MIT
