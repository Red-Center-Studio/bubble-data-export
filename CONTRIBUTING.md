# Contributing

Small, focused changes are easiest to review.

```sh
npm install
npm run check
```

Rules for changes:

- Tests use made-up data and a mocked `fetch`. No real app names, addresses, ids or tokens in the repo.
- Tokens come from environment variables only. Never add an option that takes one on the command line.
- Keep it read only on Bubble, dry run by default for D1, and no `DROP` or `DELETE`.
- No new network destinations and no telemetry.
- Plain words in messages and docs, no emojis.

By contributing you agree that your contribution is licensed under the MIT license of this repository.
