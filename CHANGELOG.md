# Changelog

CIC Station uses Semantic Versioning. This file is updated at release boundaries; GitHub Releases contain fuller release notes and artifacts.

## Unreleased

- Read-only board service (0.1.0 scope): roster loader, read-only GitHub client, board model, collector, and one service with a page, `board.json` and `/healthz`. See [docs/RUNNING.md](docs/RUNNING.md).

- Restarted as a read-only board app (ADR-0022). The Paperclip source pin, its preparation script, tests and workflow are removed.

- Product and repository renamed from Mission Control / `mission-control` to CIC Station / `cic-station`.
- Canonical documentation and governance reset completed.
- Product architecture defined as a self-hostable web/API control plane.
- Single reusable application repository with operational data and secrets kept outside Git accepted.
- Numbered requirements and ADR model established.
- AGPLv3 selected for future public reusable application source.

No CIC Station software release has been cut yet.
