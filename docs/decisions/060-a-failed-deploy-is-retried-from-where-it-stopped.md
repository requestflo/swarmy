---
id: DR-060
status: proposed
date: 2026-11-30
decision-makers: founder
affects: BR-007, BR-009, BR-011, BR-016, BR-106, BR-107, BR-110, BR-111, NFR-041, NFR-042
---

# DR-060: A failed deploy is retried from where it stopped, over what it already made

## Context and Problem Statement

A deploy that failed was a dead end (BR-106, never stuck). The Deploying screen said "the
live log below says why" and offered nothing else. A template run that stopped part-way
showed its steps and one button, Close. Worse, it left its database, cache or bucket under
the app's name, so deploying the same template again under the same name was refused
("already exists, pick another name"): the person could neither retry nor change and
redeploy without inventing a new name and leaving the old data behind. A compose file with
`build:` and no `image:` was refused with a 400 and no next action.

Three questions needed an answer: how a stopped template run is retried, how far a retry
may go over what is already under the name, and what a failed deploy offers once the app
itself went out.

## Considered Options

1. **Run the template again, and let each step reuse what an earlier run of the same
   template made.** The deploy grows an optional `resume` flag. With it, the name may
   already hold managed data and parts stamped as made by this template; each data step
   reuses what is there (the database keeps its secret and its password is read back, the
   cache's password is read from its running primary, the bucket is found by its name, a
   generated secret is adopted as it already was); the app step updates its own parts.
2. **Record the run's progress and resume at the failed step.** Keep each run's finished
   steps and their outputs (passwords included) so a retry skips them.
3. **Remove what the stopped run made, then start again.** One click that deletes the
   leftovers and redeploys from the top.

## Decision Outcome

Proposed: option 1, because it needs no new state (DR-005: Docker labels say what made a
part; nothing is stored about the run), it never holds a password outside the step that
needs it (BR-010), and it is the same path for "Retry from the failed step" and "Change and
redeploy". Option 2 would keep generated passwords between requests. Option 3 deletes data
to save a step, which a retry must never do.

- **What a retry may go over.** Only a name whose live parts are all managed data
  (`swarmy.managed=true`, what a template's data steps make) or parts stamped
  `swarmy.blueprint=<the same template>`. Every part a template deploys now carries that
  label. Anything else under the name (another app, another template's app) still refuses
  the deploy, in plain words. Without `resume` nothing changes: the name must be free.
- **A retry is audited** like any deploy, through the one audit writer, with
  `resumed: true` in its metadata (BR-007). The input grows by one optional field; nothing is
  removed or renamed (BR-011).
- **The dashboard** offers, on a stopped template run: the step it stopped at and why in
  plain words, what is kept, then **Retry from the failed step** and **Change and
  redeploy** (back to the form with every value kept, in memory only, never the URL or
  storage). Retry leads when trying again can help; Change leads when the same values would
  stop in the same place (an image that doesn't exist, a refusal by role, a taken name).
- **A deploy that went out and then stopped** reuses DR-059 ("why is my app down?" is read
  from Docker): the same rules give the cause and its one fix (more memory, the missing
  variable, put back a release that ran fine), with Retry beside it and Change and
  redeploy after. When the rules have no answer (the certificate failed, or the part is up
  again by the time swarmy looks) the screen still says why and offers the next action. A
  stage the deploy's events say failed gives way to a live "done", so a fix applied from
  that screen carries the screen on to "It's live".
- **`build:` without `image:`.** swarmy builds images only from a git repo on a builder
  node (DR-012, where builds run; DR-013, zero-config builds), and a pasted compose file
  carries no source. So the compose page names the service before Deploy, says why in
  plain words, and offers one action: deploy it from its git repo (naming the repo when the
  build context is a git URL). The deploy refusal carries the code `BUILD_NEEDED` so REST
  clients can route it too.
- **AI is not needed** for any of it (BR-111): the causes come from rules.
- **The demo** (BR-016) shows both: a template deployed under a name containing "broken"
  stops at its app step the first time, and one containing "crash" goes out and then keeps
  running out of memory until the fix is applied.

### Steps (NFR-041), from a fresh install

- A template run that stopped part-way, retried: before, it never finished under the same
  name (refused); after, **1 step** (Retry from the failed step).
- Changing a value and redeploying it: before, never under the same name; after, **2 steps**
  plus the fields changed (Change and redeploy, the change, Deploy).
- A deploy that went out and keeps running out of memory: before, about 6 steps through
  the log and the part's settings; after, **1 step** (Give it more memory).
