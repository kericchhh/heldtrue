# heldtrue

Keeps the promises your code makes, whichever agent edits it.

You state a promise in plain English and link the evidence for it: a boundary, a test, a proof or a list of files that must stay unchanged. `heldtrue` tells you, and your agent, whether each promise still holds.

**Status:** early development, not published yet.

## Commands

| Command                                   | What it does                                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `check`                                   | Checks the evidence for every rule in `rules.toml`.                                                    |
| `check --since <ref>`                     | Also asks for approval of weakened rules, changed tests and protected files, and looks for weak tests. |
| `request <rule> --since <ref> --reason …` | Asks the user to approve a change. Approves nothing.                                                   |
| `review --since <ref>`                    | Where the user approves or rejects, in a terminal.                                                     |
| `explain <rule>`                          | Shows one rule and its status.                                                                         |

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

- The linked files of one package run one after another, with five minutes for each of the two runs. A file that takes too long, for example because a test leaves a server running, is stopped and reported as `not checked`, and the other files still run. A file is stopped once it has used all the time left but 30 seconds for each file still waiting, or half of the time left if that is more.
- The whole file also runs when it does not spell out the named test's title, when another test may start a subtest with that name, or when heldtrue cannot parse the file.
- A failing subtest with the linked name is missed when the file also has a test with that name, and the subtest is started from another file, or by a renamed `test` function with a computed title.

## Weak tests

A test can pass without backing its promise. To find out, name the code the test protects:

```toml
[free-shipping-from-fifty]
promise = "Orders of 50 or more ship for free"
level = "block"
test = "test/cart.test.ts#free shipping"
code = "src/cart.ts#shippingFor"
```

`code` needs a `test` in the same rule and names a top-level function, class or variable. `check --since <ref>` then makes small changes to that code, such as `50` to `51` or `>=` to `>`, and runs the linked test on each one. If the test still passes, it is weak:

```
free-shipping-from-fifty rules.toml:5 weak test "test/cart.test.ts": src/cart.ts:1 "50" became "51" still passes (fix: add a case that fails on this change)
```

- A weak test fails `check` for a `block` rule and warns for a `warn` rule. Only the first change that the test misses is shown.
- This runs only for rules that are new since `<ref>`, or whose `test` link, `code` link or test file changed, and only when the linked test passes. `check` without `--since` never does it.
- To back a limit, a test needs three values: the limit, one just past it and one well inside. For free shipping from 50, that is 50, 49 and 80.
- At most 30 changes are tried for each rule, so a test that is not reported can still miss something. Each rule runs its test up to 32 extra times.
- Constants in the same file that the code reads are changed too.
- Your files are not touched. The changes are made in a temporary copy, which leaves out files that git ignores, except `node_modules`. A test that needs such a file is reported as `not checked`.
- Code run from the copy can still reach files outside it, through installed packages and links that leave the repository.
- Changing or removing `code` needs approval. Adding it to an existing rule does not.

heldtrue first makes the code throw. If the test still passes, it does not run that code and the rule is reported as `not checked`. This also happens when the test imports a built output such as `dist`, because only the source is changed. Link code that the test runs from source. A test that only expects some error passes too: check the error message.

Code with nothing to change, such as a constant string, is also reported as `not checked`.

## Development

```sh
npm install
npm test
npm run verify
```

`npm run verify` runs every CI check except the `heldtrue` workflow, and needs Docker for the security scans.

## License

MIT
