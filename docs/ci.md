# Running heldtrue in CI

A check on your own machine can be skipped. To keep a weakened promise out of `main`, run it in CI and protect the branch.

**Branch protection is required.** Without it heldtrue is not tamper-proof: anyone who can push to `main`, including an agent using your token, can get round every check below.

## Workflow

Save this as `.github/workflows/heldtrue.yml`. heldtrue is not published to npm yet, so the workflow builds it from a commit you choose. To use a newer one, put its full hash in `HELDTRUE_COMMIT`.

```yaml
name: heldtrue

on:
  pull_request:
  push:
    branches: [main]

permissions: {}

concurrency:
  group: heldtrue-${{ github.event.pull_request.number || github.sha }}
  cancel-in-progress: true

jobs:
  heldtrue:
    name: heldtrue
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce
        with:
          node-version: 26
          package-manager-cache: false
      - run: |
          git clone https://github.com/kericchhh/heldtrue "$RUNNER_TEMP/heldtrue"
          git -C "$RUNNER_TEMP/heldtrue" fetch origin "$HELDTRUE_COMMIT"
          git -C "$RUNNER_TEMP/heldtrue" checkout --detach "$HELDTRUE_COMMIT"
          npm --prefix "$RUNNER_TEMP/heldtrue" ci --ignore-scripts
          npm --prefix "$RUNNER_TEMP/heldtrue" run build
        env:
          HELDTRUE_COMMIT: 2cf1c3deaa005d12dd96aa1aa1783cebd30e9ed5
      - run: npm ci
      - run: npm run build --if-present
      - run: node "$RUNNER_TEMP/heldtrue/dist/cli.js" check --since "$SINCE" --require-approval
        env:
          SINCE: ${{ github.base_ref && format('origin/{0}', github.base_ref) || github.event.created && github.sha || github.event.before }}
```

- `fetch-depth: 0` is needed. A shallow checkout has no merge base, and `check` exits 2.
- `npm ci` installs your project's dependencies, which linked tests and boundary rules need. The build step is for linked tests that run built files.
- A pull request is compared with its target branch, and a push to `main` with the commit before it. The push that creates `main` has no commit before it, so it is compared with itself.
- After a force push to `main`, the commit before it may be missing from the checkout, and `check` exits 2. Branch protection blocks force pushes.
- If `rules.toml` is in a subfolder, run the last step from that folder.

## Protect the branch

In the repository settings, add a ruleset or branch protection rule for `main`:

1. Require a pull request before merging.
2. Require the `heldtrue` status check to pass.
3. Do not let anyone bypass the rule.

A pull request runs its own copy of the workflow, so it can change or remove the check. With more than one person, also require review from code owners and add this to `.github/CODEOWNERS`, with your own name:

```text
/.github/         @your-name
/rules.toml       @your-name
/approvals.toml   @your-name
```

GitHub does not let you approve your own pull request. If you work alone, leave code owner review off and read changes to these files before merging.

Give agents a token that can push branches but cannot merge to `main` or change repository settings.

## Approving a change

`check --since` asks for approval when a rule, a linked test, a snapshot or a proof file is weakened, or when a protected file changes.

| Who    | Command                                             | Effect                                               |
| ------ | --------------------------------------------------- | ---------------------------------------------------- |
| Agent  | `heldtrue request <rule> --since main --reason "…"` | Files a pending request. Approves nothing.           |
| You    | `heldtrue review --since main`                      | Approve or reject each change. Needs a terminal.     |
| Anyone | `heldtrue check --since main`                       | Pending changes warn, so work and commits can go on. |
| CI     | `check --since … --require-approval`                | Pending changes to blocking rules fail.              |

One edit to a file that affects several rules is one question in `review`, and is recorded for each rule. Adding to a boundary's `cannot-import` needs no approval.

Commit `approvals.toml` with the change it approves. A record stops counting when that change is edited, and once it is on `main`. Blank lines added to or removed from a linked test, outside its strings and the comment it starts with, do not count as edits. Making the same change again later needs a new approval.

## Protecting files

A linked test means little if the config around it can change. List the files that need your approval:

```toml
[checks-stay-strict]
promise = "The checks cannot be loosened without approval"
level = "block"
unchanged = ["tsconfig.json", ".github/workflows/**", "hooks"]
```

- Paths are relative to the folder of `rules.toml`. Each entry is a file, a folder or a glob. A folder, or a glob that matches one, covers everything inside it.
- `check --since` asks for approval of each file that is edited, added or deleted. Line endings do not count. Plain `check` only reports entries that match no files, and needs a git repository to do so.
- Changing the list needs approval. Adding a list to an existing rule does not.
- Git-ignored files count only while git tracks them. `approvals.toml` is never protected.

## Changed test helpers

`check --since` warns when something a linked test depends on changed. The warning never fails the check and needs no approval:

```text
warn undo rules.toml:4 test "test/cart.test.js" depends on changed "test/helpers/items.js" (fix: check that it still tests the promise)
```

It covers:

- Files the test imports, directly or through other helpers, when their path has a word like `test`, `spec`, `mock`, `stub` or `fixture` (or its plural): `test/helpers/items.js`, `src/test-utils.js`, `src/mockServer.js`, `src/__mocks__/clock.js`. Paths are relative to the folder of `rules.toml`. Other files count as product code, and their imports are not followed.
- The Vitest or Jest config the test runs with, including `jest` settings in `package.json` and a `vite.config` next to a `vitest.config`.
- Files that config names in `setupFiles`, `setupFilesAfterEnv`, `globalSetup` or `globalTeardown`, and the helpers they import.

A file that already needs approval, or whose change was approved, is not repeated as a warning. A rule that had no linked test at the merge base gets no warning. If git or a file cannot be read, the check prints a note instead and goes on.

It misses:

- Files a test reads without importing them, such as a fixture opened with `readFileSync`, and mocks the runner finds by itself.
- Files outside the folder of `rules.toml`.
- Imports that only an alias in the runner config resolves. Aliases in `tsconfig.json` work.
- Setup files whose path the config computes, inherits from a preset or another file, or that are relative to a changed `root` or `rootDir`.

To block such changes, list the files in `unchanged`.

## Problems that were already there

Boundary problems that the merge base already has are counted, not listed, and do not fail the check. This lets you add a boundary rule to code that breaks it. Broken links and failing tests are always reported.

## What this does not catch

- Changes to test helpers, fixtures, setup files or test runner config only warn, unless `unchanged` lists them. See [Changed test helpers](#changed-test-helpers) for what the warning misses.
- With a link to one named `node:test` test, subtests in other tests that are not started with `t.test(…)` on the test's own context.
- When every link to a file names a test, failures in the file's other tests and in hooks that only they use. In Vitest and `node:test`, also some errors thrown after a named test has ended. See [Linked tests](../README.md#linked-tests) for when the whole file runs.
- For files in an `unchanged` list: a changed file mode, a moved submodule, or edits inside a folder that is listed through a symbolic link.
- An approval written into `approvals.toml` by hand. Code owner review of that file catches it.
- A used approval that was removed from `main` and comes back, for example by reverting a revert.
- A forbidden import that already existed and now brings in more names.
- An agent that can drive a terminal as you can approve in `review`.

Files in Git LFS should not be listed in `unchanged`: they are always reported as changed.

Old problems that reach into git-ignored build output or submodules are reported as new.
