# heldtrue

Keeps the promises your code makes, whichever agent edits it.

You state a promise in plain English and link the evidence for it: a boundary, a test or a proof. `heldtrue` tells you, and your agent, whether each promise still holds.

**Status:** early development. Nothing is usable yet.

## Development

```sh
npm install
npm test
npm run verify
```

`npm run verify` runs every CI check except the guard, and needs Docker for the security scans.

## License

MIT
