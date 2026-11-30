---
id: DR-041
status: accepted
date: 2026-11-27
decision-makers: founder
affects: NFR-016, BR-075
---

# DR-041: Controller lease fence

## Context and Problem Statement

Today: 52 s, after QA-022 doubled the lease to stop false fences. Affects NFR-016, BR-075.

## Considered Options

- Keep 52 s as the default and make it a setting (chosen)
- Return to the plan's 30 s, as a setting
- Keep 52 s, fixed

## Decision Outcome

Chosen 30 Nov 2026: 52 s stays the default and becomes a setting, because it is the
behaviour QA-022 proved and BR-100 (a duration someone could want different is a named
setting with a default) rules out a fixed number.

- The setting is `SWARMY_CONTROLLER_LEASE_TTL_MS` on the controller service, 60 000 ms by
  default, from 30 s to 10 min. A holder that can't renew stops writing 8/60 of the TTL
  before it ends, never less than 8 s before (52 s at the default), and renews every sixth
  of it.
- It lives on the controller service, not in the database, because the lease guards the
  database: the controller reads it before the store opens (DR-005, DR-010).
- A challenger waits out the holder's own announced TTL, so controllers on different
  settings stay safe together.
- A setting on the controller service is the one exception to BR-101 (a setting shows the
  same in the dashboard, swarmy.yaml, REST and Terraform): the lease is read before the
  database and the API exist. The installer keeps the value across re-runs; passing it
  empty goes back to the default. Showing it read-only on the controller store screen, and
  judging the partition drill by the cluster's own lease, are follow-ups.
- Each renewal call to a manager waits at most a sixth of the lease, so a short lease can't
  bring back the false fences QA-022 fixed.
- Implemented in `apps/api/src/controller-store/lease.ts` (`leaseTimings`), tested in
  `lease.test.ts`.
