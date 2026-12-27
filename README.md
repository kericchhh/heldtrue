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

## Development

```sh
npm install
npm test
npm run verify
```

`npm run verify` runs every CI check except the guard, and needs Docker for the security scans.

## License

MIT
