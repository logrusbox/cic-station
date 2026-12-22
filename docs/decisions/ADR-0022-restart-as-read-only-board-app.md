# ADR-0022: Restart as a read-only board app; no Paperclip fork

**Status:** Accepted
**Decision date:** 2026-12-21
**Supersedes:** the Paperclip foundation plan (Fleet ADR-0002 as applied in this repository) and the 0.1.0 sequencing in ADR-0018

## Context

By December 2026 this repository held a work-domain reducer with seven tests, 21 ADRs and a pinned Paperclip source, but no service, API, database or UI. The 0.1.0 plan was an enrollment, identity and lease server for Vincent workers that do not run yet.

The crews that would use CIC Station today coordinate through GitHub issues, labels and pull requests, kept in order by small hand-run scripts. The most visible of those scripts rewrites a status board every 15 minutes: agents, claims, queue depth per ship, pull requests waiting for review or merge, and flags.

Upstream Paperclip has moved far past the September pin (weekly releases since October 2026). A fork would be stale on day one. Paperclip also runs its own task database and starts agents itself, while our queue is GitHub issues.

## Decision

1. Restart CIC Station 0.1.0 as one small **read-only board service**. It reads a roster file and GitHub, and serves one page plus `board.json` with the same data the status script publishes. It writes nothing to GitHub.
2. Grow it one script at a time. Each later version moves one job from a script into the app and lets that script be deleted: the claim timer first (with leases from the work model), then the merge gate, then review requests.
3. Do not fork Paperclip. Remove the source pin, its preparation script, tests and workflow. Revisit Paperclip, unmodified and run as-is, when Vincent workers run agents locally.
4. Keep, for later worker work: [WORK_MODEL.md](../WORK_MODEL.md) and `packages/fleet-domain/work.mjs` (the spec for claims and leases), and ADR-0003, ADR-0004, ADR-0015 and ADR-0016 (enrollment and trust).
5. Build on Node 22 with no runtime dependencies.

## Rationale

The board is the most-edited thing the crews run, it is read-only and so safe to run next to the script and compare, and replacing it removes real hand-built work instead of serving workers that do not exist yet.

## Consequences

- The managed-worker plan (enrollment, worker protocol, persistent leases) moves after the board increments in [ROADMAP.md](../ROADMAP.md). Its ADRs stay accepted as design for that later work.
- ADR-0018 still holds for multi-worker leases, but 0.1.0 no longer includes the persistent worker service.
- The deployment host and any install are the owner's decision.
