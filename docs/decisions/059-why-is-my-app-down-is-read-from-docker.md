---
id: DR-059
status: proposed
date: 2026-11-30
decision-makers: founder
affects: BR-007, BR-011, BR-100, BR-106, BR-107, BR-110, BR-111, NFR-041
---

# DR-059: "Why is my app down?" is read from Docker, and its fixes are actions swarmy already has

## Context and Problem Statement

When a part of an app is down, the app's Overview said "the rest is fine, its logs usually
say why" even when everything was down, and sent the person to the Observability tab, where
logs are off on a fresh install. The job "find out why an app is down" never finished
(BR-107, one step is the goal, five the limit; BR-106, never stuck). DR-058 (on by default
when it protects or explains) turns container logs on at install, but an app that is down
right now, or one deployed before logs were on, still needs an answer.

Three questions needed an answer: where the cause comes from, how the fix is applied, and
where the rules' thresholds live.

## Considered Options

1. **Read the cause from what Docker already knows, and apply each fix through the action
   that already owns it.** The controller reads the Swarm task's last error and exit code,
   the failed-start count, the part's live spec (memory limit, the names of its variables,
   its health check), its last printed lines through the agent's existing log path, Docker's
   health probes and the app's releases. Pure rules turn these into one cause and one fix.
   The fix runs through `services.update` (more memory, a plain variable),
   `services.setSecretVar` (a variable whose name or value looks secret, delivered as that
   variable), `services.restart` (retry) and `releases.rollback` (put back), so each keeps its
   own policy check and audit row.
2. **Wait for the telemetry suite.** Diagnose only from OTel logs and traces in ClickHouse.
3. **A new "apply diagnosis fix" mutation** that does any of the fixes behind one policy
   action.

## Decision Outcome

Proposed: option 1, because it works on a fresh install with no telemetry and no AI model
(BR-111, AI does the legwork, never required), and because reusing the existing actions means
no new policy action, no new audit path and no new agent command. Option 2 leaves the job
unfinished on a fresh install. Option 3 would need its own policy rule for every kind of fix
and would duplicate the audit rows the existing actions already write (BR-007, everything is
audited; DR-036, attribute-based policy).

- The diagnosis is composed on every read and never stored (DR-005). Rules first: killed for
  memory, a missing variable, an image that can't be pulled, a failing health check, a crash,
  a deploy just before the failures began, and "can't see why yet" with the last lines. A
  plain exit 137 is read as the memory limit unless the health check is failing (Swarm's own
  health kill says "unhealthy container", or the copy's probes are failing). Docker's own
  out-of-memory flag isn't in the agent's container snapshot yet, so it isn't used. Causes
  in the part's output are read only from its last few lines, so an older copy's lines don't
  win. Only a Docker Hub image can be rate-limited by Docker Hub. Any other registry or cache
  error says to try again, and doesn't offer a Docker Hub login.
- A variable's value never leaves the controller: the rules see only variable names
  (BR-010).
- A deploy is blamed only when it went out shortly before the current run of failures began.
  The agent reports that start as `failingSince`, a new optional field, as BR-011 (the protocol
  only grows) allows. For each copy, it is the first failure after the newest task that ran
  fine: it had a container, stayed up at least a minute and didn't fail. A task shut down
  while it was still waiting or downloading never ran, so it doesn't count. Swarm keeps only about five tasks per
  copy. So when a copy has failed for longer than that history reaches, the start is unknown
  and the agent sends nothing. Then, and with an older agent, no deploy is blamed. When the
  start is known, the release that was live then is the one in question. "Put back" offers only
  a healthy release older than that one, so it doesn't offer a release that went out during
  the failures. A release marked "replaced" is trusted as having run, because the record
  doesn't say whether it was healthy.
- **The thresholds stay code defaults for now, on purpose.** BR-100 (durations and thresholds
  are named settings with a default) asks for each to be a named setting. Each threshold is
  named, with its default, in one place: `DEFAULT_DIAGNOSIS_SETTINGS` in
  `packages/core/src/diagnosis-settings.ts`. The thresholds are:
  - how recent a deploy counts as the suspect
  - how long a task must stay up to count as having run fine
  - how much more memory to suggest, and its ceiling
  - how many lines to read, and how many of the last ones can name a cause
  - how many parts and releases to read
  - how long to wait for the lines
  - how long the controller keeps a part's reads for other viewers
  - how often the dashboard asks again

  The task summary, the rules, the controller and the dashboard all read that one object. The
  gatherer already takes it as an input. They are not yet
  something a team can change. That needs an owner (the org), and the same value in the
  dashboard, swarmy.yaml, REST and Terraform with audited changes (BR-101). This first version
  doesn't build that, because nobody can yet tell which of these numbers a team will want to
  change. Until it is built, changing one takes a release. Wiring them to an org setting is
  follow-up work and adds to this design without changing it.
- An optional plain-words explanation from a configured AI model is follow-up work; nothing
  depends on it.
