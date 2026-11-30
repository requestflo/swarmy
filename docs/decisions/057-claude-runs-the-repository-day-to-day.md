---
id: DR-057
status: accepted
date: 2026-11-30
decision-makers: founder
---

# DR-057: Claude runs the repository day to day

## Context and Problem Statement

DR-056 (Claude reviews and merges pull requests) lets Claude merge a pull request that
passes a written gate, but leaves branch clean-up, CI reruns and Claude's own tool
permissions with the founder, so each still waits for a person. On 30 Nov 2026 the founder
gave Claude complete control of the repository and its permissions, asked that what Claude
does is written down in records, and asked to work through the open design decisions one
by one.

## Considered Options

- Claude runs the repository day to day; record decisions stay with the founder (chosen)
- Keep DR-056 as it is, with the founder doing clean-up, reruns and permissions
- Claude also accepts and rejects records

## Decision Outcome

Chosen 30 Nov 2026: Claude runs the repository day to day, because the founder asked for it and the
records keep every decision visible and reversible.

Claude may, without asking each time:

- Push to `claude/*` branches, open pull requests, and merge them through the DR-056 gate.
- Delete a branch once its pull request has merged or closed, its own or the founder's.
- Rerun any CI workflow, the image build that publishes images included.
- Add allow rules for its own `git`, `gh` and `bun` commands to the local Claude Code
  settings (`.claude/settings.local.json`).
- Start the next item on the open-work list once the last one has merged, and write down
  each decision it makes on the way as a Proposed record.

Unchanged:

- Only the founder sets a record to Accepted, Rejected or Deprecated (DR-001). Claude
  drafts records and puts each one to the founder in plain English with a recommendation.
- No `--admin` merges, no direct push to `main`, and no force-push to a branch someone
  else may hold (DR-056).
- Anything that reaches outside the repository, such as cloud accounts, DNS or spending
  money, still needs the founder's word.

Revisit when a second person joins.

### Consequences

- Good: work keeps moving between the founder's visits, and every step is in a pull
  request or a record.
- Bad: a mistake can land before the founder sees it. The DR-056 gate, the record hooks and
  the Stop hook notice are the backstops, and every merge can be reverted.
