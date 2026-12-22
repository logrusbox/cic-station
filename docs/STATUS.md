# CIC Station Status

**Updated:** 2026-12-21

## Direction

CIC Station restarted on 2026-12-21 as a small read-only board app ([ADR-0022](decisions/ADR-0022-restart-as-read-only-board-app.md)). There is no Paperclip fork. Version 0.1.0 is the board; later versions take over one coordination script at a time (claim timer, merge gate, review requests). The managed-worker plan follows after that ([ROADMAP.md](ROADMAP.md)).

## Repository state

- `logrusbox/cic-station` is public. No secrets, host details or real fleet data belong here; tests and examples use made-up names.
- Version `0.1.0` build `0003`, unreleased.
- Kept from the earlier plan: the work-domain reducer (`packages/fleet-domain/work.mjs`, seven tests) and [WORK_MODEL.md](WORK_MODEL.md) as the spec for claims and leases, and the enrollment and trust ADRs (0003, 0004, 0015, 0016).
- Removed: the Paperclip source pin, its preparation script, tests and workflow.
- `main` is the only permanent branch. Work is queued as `[CIC Qn]` issues labeled `ready` and `ship:cic`.

## 0.1.0 progress

| Item | Issue | State |
|---|---|---|
| Restart docs, ADR-0022, drop the Paperclip pin | Q1 | in review |
| Roster loader | Q2 | queued |
| Read-only GitHub client | Q3 | queued |
| Board model | Q4 | queued |
| Collector | Q5 | queued |
| Board service and run docs | Q6 | queued |

## Gates

- Where the board runs is the owner's decision. Nothing is installed without the owner's words.
- Vincent physical installer and runtime verification is tracked in `logrusbox/vincent`.
