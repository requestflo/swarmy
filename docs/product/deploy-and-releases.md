# Deploy & releases — "paste your compose, deploy visually, never get locked in"

**Status: canonical product design (2026-07). Pairs with the `add-feature-slice`
and `docker-native-storage` skills for the how.**

## The feeling we are building

Someone who already has a `docker-compose.yml` should get it running on their
swarm without learning swarmy's shape first — and should be able to leave with
the exact file they came with:

1. They open a stack workspace. The **Overview tab is a live canvas**: draggable
   service cards (`web · ghcr.io/northwind/web:1.8.2 · 3/3 up · :3000`), dependency
   lines between them, per-replica status dots, a **scale-to-zero** badge on the
   idle `cdn-edge`, and an **OTEL** on/off toggle in the corner. Ports, images,
   replicas, and edges are all readable at a glance.
2. They hit **Import compose**, paste their file, and watch it resolve into cards
   — mapped fields filled in, lossy/unsupported keys flagged but _preserved_, not
   dropped. Or they start from a **blueprint** ("one form, one Deploy") and get a
   parameterised app wired to managed data + ingress in a few steps.
3. They **Deploy** (one coral CTA). The change runs the admission pipeline first;
   a blocking guardrail is refused with a plain-words reason and an admin override
   on the record. The deploy lands as a **Release** — image refs, `+N services`,
   the actor's email, a status dot.
4. The **Releases tab** watches the new release against the stack's health for a
   window and **auto-rolls-back** if it degrades. For a risky change they run a
   **canary**: `stable 90% / canary 10% · 9m left of 15m · rolls back over 5%
errors · live on shop.northwind.dev` → **Promote now** or **Abort**.
5. Any time, **Export compose** or **View as `docker service create`** hands back
   an artifact that runs on vanilla Docker Swarm. The stack keeps running if
   swarmy vanishes. No lock-in was ever taken.

No YAML-in-a-textarea as the only door. No swarmy-only manifest format. No deploy
that can't be seen, judged, and undone. It should feel like a visual editor bolted
onto plain compose — because that is exactly what it is.

## How it works (paste → canvas → admission → release)

```
compose YAML ─composeToModels─▶ ServiceModel[] (canonical, @swarmy/core/compose)
   ▲  Import compose            │  drag/edit on the CANVAS · scale-to-zero · OTEL
   │  Export / "docker           ▼
   │   service create"     modelToServiceSpec() ──▶ ServiceSpec[] (the wire spec)
   └──modelsToCompose()          │
                                 ▼
                     evaluateAdmission()  ── guardrails · exposure · image policy
                                 │  block → admin override (audited); warn → any-member override
                                 ▼
              ctx.hub.dispatch(node,'service.deploy') ──▶ agent ──▶ local Docker
                                 │
                                 ▼
                     recordRelease() ──▶ Release row (history) + swarmy.deploy.* labels
                                 │
              ┌──────────────────┴───────────────────┐
     deploy-safety worker                     deploy-canary worker
     (health gate → HEALTHY / auto-rollback)  (window/error-rate → promote / rollback)
```

Four ideas, one story:

- **One canonical model, three projections.** compose, the Swarm `ServiceSpec`,
  and the GUI form are all _views_ of a single Zod `ServiceModel`
  (`@swarmy/core/compose`). Import parses compose → model; export serialises model
  → compose; deploy projects model → wire spec. There is no swarmy-only format in
  the middle — which is why "the exact stack runs without swarmy" is a guarantee,
  not a slogan.
- **Reads are the canvas; only Deploy mutates.** The canvas is rendered from the
  hub's live inventory (Docker truth) — dragging a card writes only its `swarmy.canvas.x/y`
  labels, never a spec. A real change is one `service.deploy` dispatch. See
  `skill("agent-handlers")`.
- **Every deploy is admitted, then remembered.** The admission pipeline judges the
  specs before dispatch; the `Release` row records who shipped what compose, which
  image digests, and how the gate judged it — swarmy's own queryable history.
- **The stack owns its own release policy.** The health gate, deploy strategy, and
  live canary all live on the stack's Docker labels — so "watch this release, roll
  back if it degrades" survives a wiped controller database.

## Roles and where truth lives

- **Live services, replicas, and stack membership are Docker truth**, read from
  the hub's inventory each time — never a DB mirror. Stack membership is the
  `com.docker.stack.namespace` / `swarmy.stack` label; `swarmy.managed=true` marks
  a swarmy-deployed service. A "deployment" is _synthesised_ from replica
  convergence (`deployment.service.ts`), not a persisted row.
- **Release policy is stack-level Docker labels**: the health gate
  (`swarmy.deploy.safety` — `{windowSec, autoRollback}` JSON) and deploy strategy
  (`swarmy.deploy.strategy`) are stamped on every service in the stack; canary
  state is `swarmy.canary.of` (which stable a `<svc>--canary` sibling shadows) +
  `swarmy.canary.params` (traffic %, window, error-rate trip). Per-service
  behaviour like `swarmy.scaleToZero` and `swarmy.otel.enabled` are labels too. See
  the `docker-native-storage` skill.
- **What swarmy's DB owns is its own identity + history + convenience state**: the
  `Release` model (compose snapshot, resolved image refs, actor, strategy, gate
  verdict, status — the queryable "who shipped what, when"); the `Stack` config row
  (its `composeSource` is the authoritative exportable artifact, `ingressDriver`).
  Canvas drag positions are `swarmy.canvas.x/y` service labels; the viewport is
  browser-local.
- **The compose source is the canonical anchor.** Redeploy re-parses the stored
  `composeSource`, so a hand-edit of the source is never overruled by stale model
  state. The model is a cache over compose, not a lock-in format.

## Deploy & release behaviour

- **Admission runs on every path.** Stack deploy, image deploy, canary start,
  and rollback all call `evaluateAdmission` (guardrails · exposure · image
  policy). A `block` violation is refused unless an admin overrides (on
  `/services/new`, with a written reason that is audited); a `warn` any
  member can override; every override is audited. See `skill("hot-signal-design")`
  for how violations surface, and governance-and-access.md for the rules.
- **One image form.** A single-image deploy has one path: `/services/new`
  (`services.create`), which asks which app the service joins. Deploying into an
  app runs the stack's telemetry / error-tracking injection and stamps its labels
  (`stack.service#prepareStackServiceSpec`), exactly like a compose service.
  Anything richer is compose or swarmy.yaml. (The visual service builder and the
  flat Services list were removed in 2026-09.)
- **Stack deploy = `docker stack deploy` semantics.** `deployFromCompose` runs
  the same canonical translator (`composeToStack` in `@swarmy/core/compose`) and
  applies Docker's stack naming: service `web` in stack `shop` is the swarm
  service `shop_web` (names are swarm-global — two stacks with a `web` never
  clobber each other); named volume `pgdata` is `shop_pgdata` (persistent;
  `external` / explicitly `name:`d volumes keep their name); every service that
  lists no networks joins the attachable `shop_default` overlay (ensured before
  the deploy), and each service joins its networks with its SHORT name as a DNS
  alias, so `db:5432` resolves in-stack. Declared networks are `shop_<net>`
  (external keep theirs). Healthcheck, labels (+ `deploy.labels`), secrets,
  configs, restart, resources and placement all carry through; translator
  warnings come back in the deploy result. A redeploy keeps the ingress route
  labels stamped by `ingress.addDomain`, and a lossy rebuild (env/image/network
  patch) keeps the live network aliases (the agent carries them when a spec
  doesn't state `networkAliases`).
- **Variable interpolation = compose semantics, from the stack's variables.**
  Before translation, every string value in the compose file is interpolated
  exactly as `docker compose` / `docker stack deploy` do (`interpolateCompose`
  in `@swarmy/core/compose`): `$VAR`, `${VAR}`, `${VAR:-default}` (unset or
  empty), `${VAR-default}` (unset), `${VAR:?message}` / `${VAR?message}`
  (refuse the deploy with the message and the value's path),
  `${VAR:+alt}` / `${VAR+alt}`, nesting in defaults, and `$$` for a literal
  `$` (`sh -c 'echo $$HOME'`). Keys are never interpolated. An unset variable
  with no default becomes `""` with an `unset-variable` warning in the deploy
  result; bad syntax (`$1`, an unclosed `${`) is a 400. **Where the values come
  from:** the stack's variables — a `.env` block in the bulk `.env` editor's
  format (`parseDotenv`), sent as `envSource` on `stacks.deployFromCompose` /
  `stacks.redeploy` and stored with the stack's compose source. That is the
  `.env` half of what `docker stack deploy` reads; the shell-env half has no
  swarmy equivalent on purpose — the controller's own process environment is
  never consulted (it holds the controller's secrets). Omitting `envSource`
  reuses the stored variables, so redeploys, rollbacks and GitOps pushes keep
  them; `''` clears them. `.env` values are literal (a `$` inside one is not
  re-interpolated). Interpolated values land in the plain service spec, so
  secrets belong in secret variables, not stack variables.
- **Migrating stacks deployed before namespacing.** Older compose deploys named
  services by the bare compose key (`web`) with volumes silently dropped. On the
  next deploy of that stack, each bare-named service carrying
  `com.docker.stack.namespace=<stack>` is replaced by `<stack>_<svc>`: the new
  service deploys first and the legacy one is removed AFTER — except a legacy
  service publishing the same host port as its replacement, which is removed
  first (swarm refuses two services on one published port; expect a brief gap).
  A legacy service's anonymous volume held nothing durable (it was already lost
  on every reschedule); a legacy NAMED volume keeps being mounted under its
  existing name at the same target (warning `legacy-volume-reused`) so no data
  is orphaned. Its ingress route label moves to the new service.
- **Two-way, lossless compose.** Import preserves keys swarmy doesn't model
  (`build`, `depends_on` conditions, …) via passthrough and re-emits them on
  export; lossy normalisations (string `cpus:"0.5"` → number) are flagged, never
  silent. Round-trip is model-faithful and key-faithful, not byte-identical.
- **One validator, advisory by default.** One Zod `ServiceModel` validates the
  compose model on every path, so they cannot drift. Cross-field rules
  (healthcheck timeout > interval, reservation > limit, global +
  `maxReplicasPerNode`) live in the pure `validateModel` and are `info`/`warn`,
  never a hard block. Import keys fall into three tiers: mapped,
  swarm-incompatible (`warn`, preserved), unknown (`info`, preserved).
- **Image autocomplete goes through the controller**, never the browser (CORS,
  one shared cache, registry rate limits): search results cached ~5 min, tag
  lists ~60 s.
- **Releases are history + diff.** The Releases tab lists deploys (image ref,
  `+N services`, actor, status `deploying|healthy|rolled back|superseded`); opening
  one shows its image digests and a **compose diff** against the previous deploy,
  with one-click **Rollback** (redeploy that release's compose as a _new_ release,
  audited).
- **Health-gated deploys.** Turn on a gate (watch window 30–3600s + optional
  auto-rollback) and the deploy-safety worker judges each new release against the
  stack's health narrative after the window: healthy → promoted; degraded/down →
  FAILED, and if auto-rollback is on, the last healthy release is redeployed. A
  gate never wedges forever — `unknown` health passes after 2× the window.
- **The health check is editable, testable and visible.** Health & rollout
  edits a service's Docker health check: ask for a web page or run a command
  (or Off), every, give up after, unhealthy after, grace on start; blank means
  Docker's default, and clearing it falls back to the image's own check. Save
  sends only what changed as one `services.update` (`service.configure`), so
  Docker replaces the copies in one rolling update. **Test now**
  (`services.testHealthcheck`, audited) runs the saved check once in the newest
  running copy over the existing exec command, behind the same exec gate, and
  says the result, exit code and time. The last probes Docker keeps (5 per
  copy) come from the agents' container snapshots (`services.healthProbes`, no
  command): p50, a slow outlier, misses. The check stays on the Docker service
  spec, never in swarmy's store.
- **Canary, blue-green, rollback.** A canary deploys `<svc>--canary` (1 replica,
  no published ports) and stamps a weighted upstream onto the stable service's
  `swarmy.ingress.routes`; the deploy-canary worker promotes after a clean window
  or rolls back on an error-rate breach. Promote does a full-spec swap rebuilt from
  the live `service.inspect` so nothing is stripped; abort restores 100% stable,
  untouched.
- **Sleep when idle counts real traffic.** A service with
  `swarmy.scaleToZero.enabled` is scaled to 0 once neither the activator (which
  wakes a sleeping service on its first request) nor the edge has seen a
  request to one of its routed hosts for its idle window
  (`swarmy.scaleToZero.idleSeconds`, default 300). Once the service is awake the
  edge routes straight to it and the activator sees nothing more, so the edge's
  per-host request counts keep a busy service awake. (Before 2026-10 only the
  activator counted, and a busy service went back to sleep one idle window
  after every wake.) The counts are per host, not per path, so a host shared by
  several services keeps all of them awake: it errs towards awake. Wake links
  are signed: a cold route renders `/_wake/<service>/<token>`, an HMAC over the
  org and service keyed by `SWARMY_SECRET_KEY`, and a forged or missing token
  gets the same 404 as an unknown name. The edge rewrites to the signed path
  internally, so a visitor never sees the token.
- **Wire a part to its data on the canvas.** The app canvas draws each data
  store the app uses as its own node. In connect mode, dragging from a part to
  a store first says what changes: the variables swarmy adds, and that the
  part restarts once to pick them up. A part that already uses a store of
  that kind is refused, with where to change it. Confirming calls the same
  attach the Data tab uses (`db.inject`, `cache.attachToService`, …), with
  Undo where a detach exists.
- **Blueprints & previews.** Blueprints are a parameterised catalog (gallery →
  dry-run plan → sequential deploy through existing services). Previews are
  swarmy.yaml preview environments (PR, branch or trial deploy) torn down on
  close/delete or past `previews.ttl` — see cicd-and-registry.md.

## Secret variables (protected, not masked)

A variable marked **secret** (the lock on a row, a masked row in a `.env` paste —
`looksSecret` pre-marks likely ones — or the service's Secrets card) is stored
as a **Docker Swarm secret**: encrypted at rest in the raft log, delivered only
to that service's tasks, tmpfs-mounted at `/run/secrets/<KEY>`. The service
spec, labels, argv, logs, audit rows and the DB never carry the value — `docker
service inspect` shows only the secret's name.

- **Write-only.** After save the dashboard/API show "set · v3 · updated 3d ago by
  Ada" (labels on the secret: `swarmy.appsecret.{service,key,version,org,by,digest}`);
  replace or remove only. **Reveal** needs the `secrets.read` action (owners/admins
  via `*`, everyone else an explicit grant), reads the value from a running task
  (`cat /run/secrets/<KEY>` via exec — swarmy keeps no copy), and every reveal is
  audited (`authz.permit:secrets.read` + `secrets.reveal`).
- **Delivery.** `env` (default — apps just work): the agent wraps the container
  in a tiny POSIX shim (a value-free swarm _config_) that exports each
  `/run/secrets/<KEY>` as `$KEY` and `exec`s the image's own entrypoint +
  command; the spec carries only `SWARMY_SECRET_ENV=<names>`. Needs `/bin/sh` —
  the agent probes the image and refuses a shell-less one with the fix. `file`:
  `<KEY>_FILE=/run/secrets/<KEY>`, the convention official images read; works on
  any image.
- **Rotation.** Secrets are immutable: a new value is `<service>_<KEY>_v<N+1>`, the
  service rolls onto it (same mount path), and the app-secret GC removes the old
  version once the service has converged and its last change is past the health
  gate window (+60s, min 10 min) — so an auto-rollback still finds its secret.
  An unchanged re-paste doesn't rotate (keyed digest under `SWARMY_SECRET_KEY`).
- **Everywhere else.** Templates' generated secrets bound as a whole env value
  (`KEY: ${{ secrets.x }}`) and swarmy.yaml's `${{ secrets.x }}` are env-delivered
  the same way; compose opts in with `x-swarmy-secret-env: [TARGET]` over its
  `secrets:` refs; a compose redeploy carries dashboard-set secret variables.

## Failure modes (designed, not accidental)

| Failure                                                        | Behaviour                                                                                                                                                                          |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Controller DB wiped mid-rollout                                | Release _history_ is lost, but the gate/strategy/canary labels live on the stack's Docker objects — the workers keep judging and can still auto-rollback. The stack keeps running. |
| Health gate never gets health data                             | `unknown` health waits up to 2× the window, then passes (benefit of the doubt) — a gate must never wedge a release forever.                                                        |
| Canary's stable service disappears                             | `canaryStatus` skips it (nothing to compare or promote onto); no phantom rollout.                                                                                                  |
| Deploy blocked by a guardrail                                  | Refused before dispatch with a plain-words reason; an admin may override (member cannot, for `block`), and the override is on the record.                                          |
| Imported compose uses non-Swarm keys (`build`, `network_mode`) | Import-and-warn: kept in passthrough, shown as lossy/info, not sent to the agent. Export re-emits them. Deploy still succeeds for the mapped surface.                              |
| Compose service with `build:` but no `image:`                  | The compose page names it before Deploy and offers one action, deploy it from its git repo (the repo named when the build context is a git URL). The deploy itself refuses it up front (400 `BUILD_NEEDED`, nothing dispatched) with the same plain words (DR-060). |
| Template run stops part-way                                    | The step it stopped at and why in plain words, what is kept, then Retry from the failed step and Change and redeploy (values kept). A retry (`resume`) may go over managed data and parts stamped `swarmy.blueprint=<the same template>`, and nothing else; each data step reuses what is there (DR-060). |
| Deploy goes out, then a part won't start                       | The Deploying screen shows "why is my app down?" for it (DR-059): the cause, its one fix, Retry, and Change and redeploy. Without a rule's answer (the certificate, a part up again) it still says why and offers the next action (DR-060). |
| Stack deployed under the old bare-name scheme                  | Next deploy migrates it to `<stack>_<svc>` (new first, legacy removed after; port clashes removed first), reusing any legacy named volume by mount target.                         |
| Secret var delivered as env on a shell-less image              | The agent's `/bin/sh` probe refuses the deploy with the fix ("switch X to file delivery") — no tasks that die at start.                                                            |
| Secret var rotation fails its health gate                      | The rollback points at the previous version, which the GC keeps (converged + past the gate window before any removal).                                                             |
| Promote onto a live service                                    | Full spec rebuilt from `service.inspect` before the image swap, so env/mounts/secrets/ports/placement are carried, never silently dropped.                                         |

## Explicitly rejected

- **A swarmy-only manifest format.** The canonical model is a _superset of what
  compose and Swarm can both express_, and compose is always exportable. A
  proprietary format would trap config and break the unopinionated promise.
- **A generic JSON-Schema-to-form dump.** compose's `oneOf` unions and its ~40
  Swarm-meaningless keys make an auto-generated form surface fields that silently
  no-op. swarmy uses curated, hand-built forms over the canonical model
  instead.
- **Persisting live service/deployment state in the DB.** Replicas and convergence
  are read from Docker each time; a `Deployment` row would drift. Only swarmy's own
  _history_ (`Release`) is stored — see the `docker-native-storage` skill.
- **Storing release policy in the DB.** Health gate, strategy, and canary are stack
  behaviour → they ride Docker labels so they survive a database loss. "Stored on
  the stack itself, so it survives anything."
- **Blocking deploy on autocomplete or health data.** Image search degrades to a
  free-text field when egress is blocked; a gate with no data passes rather than
  wedges. Convenience never gates the deploy.

## Implementation map

The end-to-end shape (model → agent → service → router → UI) is the
`add-feature-slice` skill; where release policy _lives_ is the
`docker-native-storage` skill; the agent deploy dispatch is `agent-handlers`. Key
homes:

- **Canonical model + two-way compose**: `@swarmy/core/compose`
  (`composeToModels`, `modelsToCompose`, `modelToServiceSpec`, `validateModel`),
  checked live by `stacks.parseCompose` (`stack.service#parseCompose`).
- **Deploy + admission**: `packages/trpc/src/services/stack.service.ts`
  (`deployFromCompose`), `admission.service.ts` (+ `admission-guardrails`,
  `admission-exposure`, `admission-images`), `deployment.service.ts` (synthesised
  status).
- **Releases + canary**: `packages/trpc/src/services/releases.service.ts`
  (`recordRelease`, `rollbackTo`, `getSafety`/`setSafety`, `startCanary`/
  `promoteCanary`/`abortCanary`), `routers/releases.ts`, and the workers
  `apps/api/src/workers/{deploy-safety,deploy-canary,scale-to-zero}.ts`.
- **Health check edit + Test now + probes**: `packages/core/src/healthcheck.ts`
  (edit merge, the exec command), `container-health.ts` (Docker's record),
  `packages/trpc/src/services/service-health.service.ts`; the agent's
  `apps/agent/src/health-probes.ts`.
- **Signed wake links**: `packages/core/src/wake-token.ts`,
  `apps/api/src/{activator,activator-auth}.ts`.
- **Blueprints**: `services/blueprints.service.ts` (+ `blueprints/catalog.ts`).
  Previews live with git apps (`services/apps.service.ts`).
- **Data model**: `packages/db/prisma/schema/releases.prisma` (`Release`) and
  `schema/cluster.prisma` (`Stack`).
- **UI**: `apps/app/src/components/canvas/*` (service canvas, inspector, toolbar,
  layout; data nodes and connect mode in `canvas/{data-nodes.ts,connect/*}`),
  `components/releases/*` (releases feed, canary panel, release detail),
  environments side by side `components/gitops/environments/*`,
  `components/blueprints/*`, the Config sub-tabs `components/app-tabs/{variables,scaling,rollout,placement,jobs}/*`,
  Paste .env `components/env/paste-page/*`, and routes
  `apps/app/src/routes/_authed/stacks/$name.{index,releases}.tsx`,
  `stacks/$name.config.*.tsx` + `services/new.tsx` (the one image form).
