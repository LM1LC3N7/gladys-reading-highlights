# gladys-reading-highlights

[Gladys Assistant](https://gladysassistant.com) external integration for
**Readwise** and **Reader**: the highlights of the daily review and the first
of them, the documents in the Reader Inbox, Later and Shortlist, and five
scene triggers (daily review ready, daily review completed, document saved,
document finished, highlight added). Read only, through the official
Readwise API, with the user's personal access token.

Readwise, Readwise Reader and the Readwise logos are trademarks of Readwise,
Inc.; this is an unofficial integration, not affiliated with nor approved by
Readwise, Inc. Their terms reserve the marks, hence a descriptive name and no
logo. **Never tested with a real Readwise account**:
written from the official API documentation, tested against a simulated
Readwise.

- User documentation: [English](docs/en.md), [français](docs/fr.md).
- Built on [`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js)
  0.16; Gladys 5.1.0 or later (scene triggers).

## Development

```bash
npm install
npm test               # node --test, against the SDK's fake Gladys and a fake Readwise
npm run lint
npm run format:check
npm run cover          # regenerates cover.png
npm run validate:manifest
node scripts/mutants.mjs   # mutation check of the guards (slow, one at a time)
```

See [CLAUDE.md](CLAUDE.md) for the architecture and the rules, and
[TODO.md](TODO.md) for the decisions and what comes next.

## License

Apache-2.0, see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
