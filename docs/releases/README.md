# Release requirements

Every release must keep a requirement and acceptance record before its Git tag is built.

- File name: `docs/releases/v<version>.md`
- Copy [the template](_template.md).
- Mark completed requirements with evidence. Record blocked or deferred items honestly.
- Keep user-facing changes and validation commands in the same record.
- `scripts/build-release.mjs` refuses to build unless the matching file exists.

Records:

- [v2.0.0](v2.0.0.md)
- [v2.1.0](v2.1.0.md)
- [v2.1.1](v2.1.1.md)
- [v2.1.2](v2.1.2.md)
- [v2.1.3](v2.1.3.md)
- [v2.1.4](v2.1.4.md)
- [v2.2.0](v2.2.0.md)
- [v2.3.0](v2.3.0.md)
