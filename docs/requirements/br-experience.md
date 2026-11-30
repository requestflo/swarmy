# Business requirements: simple from the first minute

The founder's direction of 30 Nov 2026: swarmy should feel like nothing else on the market. People
should be surprised by how little they have to do. Every design starts from an empty install, nobody
ever gets stuck, a job takes one step where possible and five at most, and swarmy leans on AI and
automation to do the work while the person confirms.

A **step** is one click, one typed field or one decision. Waiting while progress is shown is not a
step. A safety confirmation that a decision record requires counts as one step and is never removed
to make the count (DR-017, destructive GitOps steps wait for a person; DR-018, upgrades start with
an admin's click; DR-028, failover promotes only a copy proven caught up). These rules apply to the
default path; BR-098 (configurable by default) still lets a team change any of it.

## BR-106 · Never stuck

- Status: Accepted
- Revision: 1
- Accepted: 2026-11-30
- Today: About 350 dashboard errors show the server's raw message in a toast that disappears; a failed deploy, a failed template step and an app that is down offer no way forward.

WHEN any action, check or background job fails or is refused, THE SYSTEM SHALL say why in plain words and offer at least one way forward that stays on screen: a fix it can apply, an automatic retry with the time of the next attempt, or the next action and who can take it.

## BR-107 · One step is the goal, five the limit

- Status: Accepted
- Revision: 1
- Accepted: 2026-11-30
- Today: Deploying from git takes about 13 steps with two trips to GitHub and an editor; adding a domain takes 5 to 8, half of them at the registrar; finding out why an app is down never finishes.

WHEN a person starts a job, THE SYSTEM SHALL complete it in at most five steps, SHALL aim for one, AND SHALL fill every other value from a default or from what it can detect.

## BR-108 · Designed from empty

- Status: Accepted
- Revision: 1
- Accepted: 2026-11-30
- Today: Most product docs start from an estate that already has stacks, repos, clusters or ingress nodes; no doc designs the first run after install.

WHEN a screen, list or feature has nothing in it yet, THE SYSTEM SHALL show what it is for and one action that creates the first item there, without sending the person to another screen first.

## BR-109 · What a job needs comes with it

- Status: Accepted
- Revision: 1
- Accepted: 2026-11-30
- Today: Backups need object storage turned on from a panel hidden at Controls depth; a build with no builder node stops at a message; a new database is never connected to the app.

WHEN a job needs something that doesn't exist yet, such as a builder, the registry, object storage, a backup destination, the mesh or a database connection, THE SYSTEM SHALL set it up inside the same flow, under the same confirmation.

## BR-110 · swarmy prepares, the person confirms

- Status: Accepted
- Revision: 1
- Accepted: 2026-11-30
- Today: Exposure violations, failed health gates and refused deploys explain the problem and leave the fix to the person.

WHEN swarmy can work out what a job or a fix needs, THE SYSTEM SHALL prepare the whole change as a plan in plain words that the person confirms in one step, AND SHALL keep every confirmation a decision record requires.

## BR-111 · AI does the legwork, never required

- Status: Accepted
- Revision: 1
- Accepted: 2026-11-30
- Today: The AI gateway serves models to apps; swarmy itself uses AI only to draft a swarmy.yaml and suggest indexes. The ⌘K box matches fixed phrases.

WHERE an AI provider or an in-cluster model is set up, THE SYSTEM SHALL use it to explain failures in plain words, draft fixes and config as plans the person confirms (BR-110), and turn a request typed in plain words into a swarmy action, AND WHERE none is set up, every flow SHALL still work through rules and defaults (BR-041, no third-party service needed day to day).
