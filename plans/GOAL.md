# The goal: simple from the first minute

This is the standing prompt for every Claude session working on swarmy's product. Start a
session with:

> Read `plans/GOAL.md` and carry on with the next item.

or run it on a timer with `/loop Read plans/GOAL.md and carry on with the next item.`

---

## What we're building

swarmy is your own cloud, on your own hardware (BR-001). The bar is that people can't believe
how little they had to do. Most tools in this space hand you a pile of settings and a manual;
swarmy should look at what you've got, work out what you need, and get it done with you
saying yes.

Every design and every change is judged against these rules:

1. **Start from empty.** Picture a fresh install: one server, no apps, no domains, no
   backups, no teammates. Design that screen first, then the busy one (BR-108).
2. **One step is the goal, five the limit.** A step is a click, a typed field or a decision.
   Count them from empty. Anything swarmy can detect or default, it fills in (BR-107).
3. **Never stuck.** Every failure, refusal and empty screen says why in plain words and
   offers a way forward that stays on screen: a fix, an automatic retry, or the next action
   and who can take it (BR-106).
4. **What a job needs comes with it.** No "turn on X first". If a job needs a builder,
   storage, a backup destination or a database connection, it sets that up in the same flow
   (BR-109).
5. **swarmy prepares, the person confirms.** Work out the whole change, show it as a short
   plan in plain words, and let the person confirm it in one step. Safety confirmations
   that a record requires stay, and count as one step (BR-110).
6. **AI does the legwork, never required.** When a model is set up, use it to explain
   failures, draft fixes and config, and turn a plain-words request into an action. Without
   one, everything still works through rules and defaults (BR-111).
7. **Configurable by default still wins.** The steps above are the default path. A team can
   still change any behaviour without code (BR-098, the paramount rule).

## How to work

- Follow `AGENTS.md`: read the Accepted records for the area and load the area's skill.
- Take the next unchecked item in the queue below. One item is one pull request.
- Before building, write the journey down: today's steps from empty, the target steps, and
  every dead end on the way. Put it in the pull request description.
- Build the change across the stack. Add or update the journey test that counts the steps
  from an empty install (NFR-041, steps per job), and the tests for each way forward
  (NFR-042, no dead ends).
- Write each decision you make on the way as a Proposed record, and cite record IDs in code,
  tests and commits. When a rule above conflicts with an Accepted record, stop, cite it, and
  draft a superseding record for the founder.
- Land it through the `review-and-merge` skill (DR-056, Claude reviews and merges pull
  requests; DR-057, Claude runs the repository day to day), tick the item, and move on.
- Talk to the founder in plain English and describe every record and pull request number
  you mention.

## The queue

From the 30 Nov 2026 review of the dashboard and the product docs. Steps are counted from a
fresh install today.

- [x] **Why is my app down?** Today it never finishes: nothing says why, and logs are off.
      Target: the cause at the top of the app in plain words, with one fix button (add
      memory, set the missing variable, or roll back). Needs DR-058 (on by default when it
      protects or explains).
- [ ] **A failed deploy is never a dead end.** Today: "the live log below says why".
      Target: the failed step in plain words, with Retry and "Change and redeploy"
      (`deploy/deploying-view.tsx`, `blueprints/blueprint-deploy-result.tsx`).
- [ ] **One error handler.** About 350 mutations show raw server text in a toast that
      disappears. Target: one shared handler that shows the cause, the next step and a retry,
      and stays on screen; every error code maps to a way forward (NFR-042).
- [ ] **Backups on from day one.** Today: 5 steps through a hidden panel, about 10 with your
      own S3. Target: on at install, or one step (DR-058).
- [ ] **Deploy from git in three steps.** Today: about 13, with two trips to GitHub and an
      editor. Target: paste a repo URL; swarmy drafts swarmy.yaml, opens the pull request
      itself (DR-046, the dashboard writes to git through pull requests only), provisions
      the databases it found, builds and deploys behind one confirm.
- [ ] **A database connects itself.** Today: about 7 steps, impossible before an app exists,
      and never connected. Target: "Add Postgres to web?", one confirm, DATABASE_URL set.
- [ ] **Domains that set themselves up.** Today: 5 to 8 steps, half at the registrar.
      Target: with a stored Cloudflare or Route 53 token, adding a domain creates the
      records, verifies them and issues the certificate in one step.
- [ ] **Servers that configure themselves.** Today: four decisions per server (ingress,
      outlet, region, cost). Target: inferred from the box and shown as one "Looks right?"
- [ ] **Every empty state has its one action.** Start with the 15 dead ends found in the
      review: the restore grid, releases, builders, buckets, Studio, members and the front
      door.
- [ ] **⌘K understands plain words.** Today it matches fixed phrases (`lib/intents.ts`).
      Target: with a model set up, free text becomes one of swarmy's actions, shown as a
      plan to confirm.
- [ ] **Zero to live in one line.** The installer asks only for an email; the first box is
      controller, server, builder, registry and edge; the dashboard opens on "Deploy your
      first app" (NFR-038, a first app live within 10 minutes).
- [ ] **Restore as one confirm.** "Replace the live one" stops the app, restores and starts
      it again in one confirmed action.

## Never

- Never remove a safety confirmation that a record requires to save a step.
- Never make AI required: every flow works without a model.
- Never set a record to Accepted or Rejected; the founder does (DR-001, the record system).
- Never design only the busy screen.
