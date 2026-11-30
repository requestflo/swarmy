---
id: DR-058
status: accepted
date: 2026-11-30
decision-makers: founder
affects: BR-006, BR-106, BR-107, BR-108, BR-109, BR-111, NFR-038, NFR-041
---

# DR-058: On by default when it protects or explains

## Context and Problem Statement

BR-006 (features are off by default, pluggable and individually disableable) means a fresh
install has nothing switched on. Two of the founder's new rules break on that:

- Turning on backups, the very first job, is a dead end. The main button is disabled until
  object storage is on, and that switch sits in a panel hidden at the Controls depth
  (BR-106, never stuck; BR-109, what a job needs comes with it).
- "Why is my app down?" never gets an answer on a fresh install, because logs and traces are
  off. Turning them on helps only after the next deploy (BR-107, five steps at most).

AI has the same problem from the other side. BR-111 (AI does the legwork, never required)
wants swarmy to explain failures and draft fixes, but no model is set up out of the box, and
BR-041 (no third-party service needed day to day) says one can't be required.

## Considered Options

1. **On by default when it protects or explains.** At install, swarmy turns on what keeps
   data safe and what explains failures: object storage, nightly backups of every volume and
   database to it, and container logs. Each can still be turned off, as BR-006 asks. Every
   other feature stays off but is offered, with one step, at the moment it is needed (BR-109).
2. **Off, but offered.** Nothing is on at install. swarmy notices each need (an app with no
   backup, an app that is down with no logs) and offers to turn the feature on with one step.
3. **Keep BR-006 as it is.**

For AI, in all three options: swarmy uses a model when one is set up, through a driver
(BR-099, your tool for each job), and every flow has a rule-based answer without one.

## Decision Outcome

Chosen 30 Nov 2026: option 1, on by default when it protects or explains, because protection
and explanation are what make the first ten minutes feel finished, and a team that doesn't
want them turns them off in one step. Option 2 left a first-time user finding out about
backups only after something broke.

- At install, swarmy turns on object storage, nightly backups of every volume and database
  to it, and container logs. Each can be turned off in one step, as BR-006 asks.
- Every other feature stays off and is offered, in one step, at the moment a job needs it
  (BR-109).
- AI runs through a driver (BR-099) when a model is set up; every flow has a rule-based
  answer without one (BR-111).
- This adds a stated exception to BR-006 for protection and explanation; it supersedes
  nothing. The install and the Backups and Observability screens change to match.
