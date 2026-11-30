# Non-functional requirements: interaction capability

Quality targets under ISO/IEC 25010:2023 "Interaction capability". Every number is already in swarmy's docs or code; "Checked by" says how far it is proven.

## NFR-036 · Accessibility

- Status: Proposed
- Revision: 1
- Target: WCAG 2.2 AA: text contrast 4.5:1, touch targets at least 44 px, usable at 390 px wide
- Checked by: One-off audit, not in CI

## NFR-037 · Clean dashboard

- Status: Proposed
- Revision: 1
- Target: Every route loads with no console errors and no failed requests
- Checked by: Playwright sweep, results never recorded

## NFR-038 · Time to first app

- Status: Proposed
- Revision: 1
- Target: A first app live within 10 minutes of pasting the install line
- Checked by: None; the quickstart promises it

## NFR-041 · Steps per job

- Status: Accepted
- Revision: 1
- Accepted: 2026-11-30
- Target: From a fresh install, each core job takes at most 5 steps (BR-107), with a median of 3 or fewer: install, add a server, first app from git, deploy compose, add a domain, add a database and connect it, turn on backups, restore, invite a teammate, roll back, and find out why an app is down
- Checked by: None yet; planned as one Playwright journey per job that starts from an empty install, counts clicks, typed fields and decisions, and fails CI above 5

## NFR-042 · No dead ends

- Status: Accepted
- Revision: 1
- Accepted: 2026-11-30
- Target: Every error code and every empty state offers a way forward (BR-106, BR-108): zero dead-end screens
- Checked by: None yet; planned as a unit test that maps every tRPC and REST error code to a fix, a retry or a next action, and a Playwright sweep of empty and failing states
