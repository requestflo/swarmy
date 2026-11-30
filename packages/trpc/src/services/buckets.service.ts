/**
 * Object storage buckets — Garage bucket/key CRUD, quotas, usage, service attach
 * (slice A4, platform buildout).
 *
 * All bucket/key state lives IN Garage (the admin API is the source of truth) —
 * no Prisma model. The controller reaches the admin API the same way the
 * replicated-store slice does: it never talks to the overlay itself, it
 * dispatches to an agent. Concretely each admin call is a `container.runOnce`
 * curl dispatched via a swarm MANAGER, attached to the shared `swarmy`
 * overlay, hitting `http://swarmy-garage:3903/v1` by swarm DNS — the store
 * publishes NO ports. The admin token rides as one-shot container env —
 * mirroring `handlers/storage.ts#adminCallOnOverlay` on the agent side.
 *
 * Attach mirrors `manageddb.service.ts#injectConnection` / cache attach:
 * a bucket-scoped Garage key is minted, its secret becomes a Docker secret
 * (`secret.create`), and the app service is redeployed with `S3_*` env + the
 * secret ref + `swarmy.s3.*` labels (Docker-truth for the wiring).
 */
import {
  buildInventory,
  STACK_LABEL,
  UNGROUPED,
  type AttachBucketInput,
  type BucketAttachResult,
  type BucketAttachmentView,
  type BucketDetailView,
  type BucketKeyCreatedView,
  type BucketKeysView,
  type BucketPermissionsView,
  type BucketQuotaView,
  type BucketsOverview,
  type BucketSummaryView,
  type CreateBucketInput,
  type GrantKeyOnBucketInput,
  type InvService,
  type SetBucketQuotaInput,
  type SetBucketWebsiteInput,
  type StorageAccessKeyView,
} from '@swarmy/core';
import { TRPCError } from '@trpc/server';
import { decryptSecret, encryptSecret } from '@swarmy/core/crypto';
import type { RunOnceResult } from '@swarmy/core/protocol';
import { systemImage } from '@swarmy/core/system-images';
import type { OrgContext } from '../context';
import { commandRejected, mapDispatchError, notFound } from '../errors';
import { writeAudit } from './audit.service';
import { resolveManagerNode } from './dispatch.service';
import { patchLiveService } from './service-patch';
import { GARAGE_NETWORK, GARAGE_S3_PORT, garageAdminRoot, garageAdminUrl } from './garage-render';
import { MAX_PRESIGN_EXPIRES_SECONDS, presignS3Url } from './s3-presign';
import { bucketInfoUrlPrefix, garageMajorOf, toGarageRequest, type GarageCall, type GarageMajor } from './garage-admin';
import { parsePhysicalSecretName, physicalSecretName } from './secretsMgr.service';
import { bucketAccessRepo, storageClusterRepo } from './storage-cluster.repo';
import { platformKeyPurpose, planPlatformKeyGc, reservedKeyNameReason, type GcKey } from './platform-keys';

// Keep in lockstep with replicatedStore.service.ts (same deployment).
const STORE_SERVICE_NAME = 'swarmy-garage';
/** Pinned curl image for one-shot admin calls (no jq — parsing is controller-side): the BOM's `curl`. */
export const CURL_IMAGE = systemImage('curl').ref;
const DISPATCH_TIMEOUT_MS = 45_000;

// ── Docker-truth labels stamped on ATTACHED app services ─────────────────────
/** Bucket name the service is wired to. */
export const S3_BUCKET_LABEL = 'swarmy.s3.bucket';
/** The bucket-scoped Garage access key id minted for the service. */
export const S3_KEY_LABEL = 'swarmy.s3.key';
/** Docker secret name carrying the secret access key. */
export const S3_SECRET_LABEL = 'swarmy.s3.secret';

// ── Pure request/response builders (unit-tested) ─────────────────────────────

/** Admin API base as seen from a one-shot container on the swarmy overlay. */
export function garageAdminBase(): string {
  return garageAdminUrl(STORE_SERVICE_NAME);
}

/**
 * The `container.runOnce` payload for one admin script: curl image, env-only
 * secrets, attached to the store's overlay (never `host` — nothing is
 * published on the node). Pure — exported for tests.
 */
export function adminRunOncePayload(script: string, env: Record<string, string>) {
  return {
    image: CURL_IMAGE,
    entrypoint: ['/bin/sh', '-c'],
    cmd: [script],
    env,
    networks: [GARAGE_NETWORK],
    pull: true,
    timeoutMs: DISPATCH_TIMEOUT_MS,
  };
}

/**
 * Networks an attached app must join to resolve `swarmy-garage`: its own plus
 * the store overlay (idempotent). Pure — exported for tests.
 */
export function withStoreNetwork(networks: string[]): string[] {
  return networks.includes(GARAGE_NETWORK) ? networks : [...networks, GARAGE_NETWORK];
}

/**
 * Whether a service must stay on the shared store overlay after its bucket is
 * detached: it is still routed (the edge dials it there) or still ships OTLP to
 * the collector. Otherwise detach leaves the network too — least privilege,
 * and attach/detach stay symmetric. Pure.
 */
export function keepsSharedNetworkAfterDetach(app: { labels: Record<string, string>; env: string[] }): boolean {
  let routed = false;
  try {
    const raw = app.labels['swarmy.ingress.routes'];
    routed = !!raw && Array.isArray(JSON.parse(raw)) && (JSON.parse(raw) as unknown[]).length > 0;
  } catch {
    routed = true; // unreadable routes label: fail safe, keep the edge path
  }
  const observed = app.env.some((e) => e.startsWith('OTEL_EXPORTER_OTLP_ENDPOINT='));
  return routed || observed;
}

/** In-swarm S3 endpoint attached apps receive (mirrors replicatedStore.endpointFor). */
export function garageS3Endpoint(): string {
  return `http://${STORE_SERVICE_NAME}:${GARAGE_S3_PORT}`;
}

export const STATUS_MARKER = '__SWARMY_STATUS__:';
export const BUCKET_MARKER = '__SWARMY_BUCKET__:';

/**
 * One-shot shell script for a single admin call. The token and (optional) JSON
 * body ride as container env — never argv, never disk — per the runOnce
 * one-shot-secret contract. Output = `__SWARMY_STATUS__:<code>` + response body.
 */
export function buildAdminScript(): string {
  return [
    'set -eu',
    'H="Authorization: Bearer $GARAGE_ADMIN_TOKEN"',
    'if [ -n "${GARAGE_BODY:-}" ]; then',
    '  code=$(curl -sS -o /tmp/swarmy.out -w \'%{http_code}\' -X "$GARAGE_METHOD" -H "$H" -H "Content-Type: application/json" --data-binary "$GARAGE_BODY" "$GARAGE_URL")',
    'else',
    '  code=$(curl -sS -o /tmp/swarmy.out -w \'%{http_code}\' -X "$GARAGE_METHOD" -H "$H" "$GARAGE_URL")',
    'fi',
    `echo "${STATUS_MARKER}$code"`,
    'cat /tmp/swarmy.out',
  ].join('\n');
}

/**
 * One-shot script fetching bucket info for a controller-provided id list in a
 * single container run (avoids one runOnce per bucket on every overview poll).
 */
export function buildBucketDumpScript(): string {
  return [
    'set -eu',
    'H="Authorization: Bearer $GARAGE_ADMIN_TOKEN"',
    'for id in $GARAGE_BUCKET_IDS; do',
    `  echo "${BUCKET_MARKER}$id"`,
    '  curl -sS -H "$H" "$GARAGE_BUCKET_INFO$id" || true',
    '  echo ""',
    'done',
  ].join('\n');
}

export interface AdminResponse {
  status: number;
  body: string;
}

/** Parse `buildAdminScript` output → { status, body }. */
export function parseAdminOutput(output: string): AdminResponse {
  const idx = output.indexOf(STATUS_MARKER);
  if (idx < 0) return { status: 0, body: output.trim() };
  const rest = output.slice(idx + STATUS_MARKER.length);
  const nl = rest.indexOf('\n');
  const code = Number.parseInt((nl >= 0 ? rest.slice(0, nl) : rest).trim(), 10);
  return {
    status: Number.isNaN(code) ? 0 : code,
    body: nl >= 0 ? rest.slice(nl + 1).trim() : '',
  };
}

/** Extract bucket ids from `GET /v1/bucket?list` JSON. */
export function parseBucketIds(listJson: unknown): string[] {
  if (!Array.isArray(listJson)) return [];
  return listJson
    .map((b) => (b && typeof b === 'object' ? (b as { id?: unknown }).id : undefined))
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
}

/** Split `buildBucketDumpScript` output into per-bucket JSON payloads. */
export function parseBucketDump(output: string): Map<string, string> {
  const out = new Map<string, string>();
  const parts = output.split(BUCKET_MARKER);
  for (const part of parts.slice(1)) {
    const nl = part.indexOf('\n');
    if (nl < 0) continue;
    const id = part.slice(0, nl).trim();
    const body = part.slice(nl + 1).trim();
    if (id && body) out.set(id, body);
  }
  return out;
}

/** Garage `GetBucketInfo` — the fields we consume (defensively normalized). */
interface GarageBucketInfo {
  id?: string;
  globalAliases?: string[];
  websiteAccess?: boolean;
  objects?: number;
  bytes?: number;
  unfinishedUploads?: number;
  quotas?: { maxSize?: number | null; maxObjects?: number | null };
  keys?: Array<{
    accessKeyId?: string;
    name?: string;
    permissions?: { read?: boolean; write?: boolean; owner?: boolean };
  }>;
}

/** Normalize a Garage bucket-info payload into the view shape. */
export function normalizeBucketInfo(raw: unknown): BucketSummaryView & {
  keys: Array<{ accessKeyId: string; name: string; permissions: BucketPermissionsView }>;
} {
  const b = (raw ?? {}) as GarageBucketInfo;
  const quotas: BucketQuotaView = {
    maxSizeBytes: typeof b.quotas?.maxSize === 'number' ? b.quotas.maxSize : null,
    maxObjects: typeof b.quotas?.maxObjects === 'number' ? b.quotas.maxObjects : null,
  };
  const keys = (b.keys ?? [])
    .filter((k) => typeof k.accessKeyId === 'string')
    .map((k) => ({
      accessKeyId: k.accessKeyId as string,
      name: k.name ?? '',
      permissions: {
        read: Boolean(k.permissions?.read),
        write: Boolean(k.permissions?.write),
        owner: Boolean(k.permissions?.owner),
      },
    }));
  return {
    id: b.id ?? '',
    name: b.globalAliases?.[0] ?? b.id ?? '',
    usageBytes: typeof b.bytes === 'number' ? b.bytes : 0,
    objects: typeof b.objects === 'number' ? b.objects : 0,
    unfinishedUploads: typeof b.unfinishedUploads === 'number' ? b.unfinishedUploads : 0,
    website: Boolean(b.websiteAccess),
    quotas,
    keyCount: keys.length,
    keys,
  };
}

/** `POST /v1/bucket/allow|deny` body. */
export function buildGrantBody(
  bucketId: string,
  accessKeyId: string,
  permissions: BucketPermissionsView,
): string {
  return JSON.stringify({
    bucketId,
    accessKeyId,
    permissions: {
      read: Boolean(permissions.read),
      write: Boolean(permissions.write),
      owner: Boolean(permissions.owner),
    },
  });
}

/** `PUT /v1/bucket?id=` body setting quotas (null = unlimited). */
export function buildQuotaBody(quotas: BucketQuotaView): string {
  return JSON.stringify({
    quotas: { maxSize: quotas.maxSizeBytes, maxObjects: quotas.maxObjects },
  });
}

/** `PUT /v1/bucket?id=` body toggling website access (OFF keeps docs unset). */
export function buildWebsiteBody(input: {
  enabled: boolean;
  indexDocument?: string;
  errorDocument?: string;
}): string {
  return JSON.stringify({
    websiteAccess: input.enabled
      ? {
          enabled: true,
          indexDocument: input.indexDocument ?? 'index.html',
          ...(input.errorDocument ? { errorDocument: input.errorDocument } : {}),
        }
      : { enabled: false },
  });
}

/** Docker secret name for an attach (Docker allows [a-zA-Z0-9-_.], ≤64 chars). */
export function attachSecretName(service: string, bucket: string): string {
  const clean = (s: string) => s.replace(/[^a-zA-Z0-9_.-]/g, '-');
  return `swarmy-s3-${clean(service)}-${clean(bucket)}`.slice(0, 64);
}

/** Garage key name for an attach (visible in key lists — keep it descriptive). */
export function attachKeyName(service: string, bucket: string): string {
  return `swarmy-attach-${service}-${bucket}`.slice(0, 64);
}

/**
 * The S3_* env an attached app receives (secret rides as a file, not env).
 * `S3_PUBLIC_ENDPOINT` — the org's public S3 endpoint, when there is one — is
 * what an app signs browser-facing presigned URLs for; `S3_ENDPOINT` (the
 * in-swarm name) stays what it talks to. Links signed for the public endpoint
 * answer once the bucket's reach is Public.
 */
export function buildAttachEnv(input: {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretName: string;
  publicEndpoint?: string | null;
}): Record<string, string> {
  return {
    S3_ENDPOINT: input.endpoint,
    ...(input.publicEndpoint ? { S3_PUBLIC_ENDPOINT: input.publicEndpoint } : {}),
    S3_REGION: input.region,
    S3_BUCKET: input.bucket,
    S3_ACCESS_KEY_ID: input.accessKeyId,
    S3_SECRET_ACCESS_KEY_FILE: `/run/secrets/${input.secretName}`,
  };
}

/**
 * Next Docker-secret name for a key rotation, following the secret-family
 * versioning codec from `secretsMgr.service.ts`: the attach-time secret
 * (`swarmy-s3-<svc>-<bucket>`) becomes the family; each rotation appends
 * `__v<n>`. The family doubles as the stable mount target so the app's
 * `S3_SECRET_ACCESS_KEY_FILE` path survives every subsequent rotation.
 */
export function rotatedSecretName(current: string): { family: string; name: string } {
  const parsed = parsePhysicalSecretName(current);
  // ≤56 chars leaves room for the `__v<n>` suffix inside Docker's 64-char cap.
  const family = (parsed?.family ?? current).slice(0, 56);
  const name = physicalSecretName(family, (parsed?.version ?? 1) + 1);
  return { family, name };
}

/** Env var keys `buildAttachEnv` owns (removed again on detach). */
export const ATTACH_ENV_KEYS = [
  'S3_ENDPOINT',
  'S3_PUBLIC_ENDPOINT',
  'S3_REGION',
  'S3_BUCKET',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY_FILE',
] as const;

// ── Store access ──────────────────────────────────────────────────────────────

export interface StoreHandle {
  region: string;
  adminToken: string;
  memberNodeIds: string[];
  /** Garage generation the store runs — selects the admin API dialect. */
  major: GarageMajor;
}

/** Load the org's StorageCluster row; null when the store is off/never set up. */
async function loadStore(ctx: OrgContext): Promise<StoreHandle | null> {
  const row = await storageClusterRepo.find(ctx, ctx.activeOrgId);
  if (!row || !row.enabled || row.driver === 'NONE' || !row.adminTokenRef) return null;
  return {
    region: row.region,
    adminToken: decryptSecret(row.adminTokenRef),
    memberNodeIds: Array.isArray(row.memberNodeIds) ? (row.memberNodeIds as string[]) : [],
    major: garageMajorOf(row.engineImage),
  };
}

export async function requireStore(ctx: OrgContext): Promise<StoreHandle> {
  const store = await loadStore(ctx);
  if (!store) {
    throw commandRejected(
      'object storage is disabled — enable the replicated store on the Backups page first',
    );
  }
  return store;
}

/**
 * Where admin one-shots run: a swarm manager. The curl container attaches to
 * the attachable `swarmy` overlay and reaches the store by service DNS, so no
 * member-local published port is needed (and none exists).
 */
async function storeNode(ctx: OrgContext, _store: StoreHandle): Promise<{ id: string }> {
  return resolveManagerNode(ctx);
}

/** A call in Garage's v1 vocabulary, translated per engine by {@link toGarageRequest}. */
type AdminCall = GarageCall;

/** Dispatch one admin call as a runOnce curl; throws a typed error on HTTP ≥400. */
export async function garageAdmin(ctx: OrgContext, store: StoreHandle, call: AdminCall): Promise<string> {
  const node = await storeNode(ctx, store);
  const req = toGarageRequest(call, store.major);
  let res: RunOnceResult;
  try {
    res = await ctx.hub.dispatch<RunOnceResult>(
      node.id,
      'container.runOnce',
      adminRunOncePayload(buildAdminScript(), {
        GARAGE_ADMIN_TOKEN: store.adminToken,
        GARAGE_METHOD: req.method,
        GARAGE_URL: `${garageAdminRoot(STORE_SERVICE_NAME)}${req.path}`,
        ...(req.body ? { GARAGE_BODY: req.body } : {}),
      }),
      { timeoutMs: DISPATCH_TIMEOUT_MS + 15_000 },
    );
  } catch (e) {
    throw mapDispatchError(e);
  }
  const { status, body } = parseAdminOutput(res.output);
  if (res.exitCode !== 0 && status === 0) {
    throw commandRejected(`object store unreachable: ${res.output.slice(-300) || 'curl failed'}`);
  }
  if (status >= 400) {
    let message = body.slice(0, 300);
    try {
      const parsed = JSON.parse(body) as { message?: string };
      if (parsed.message) message = parsed.message;
    } catch {
      // non-JSON error body — keep the raw slice
    }
    throw commandRejected(`garage admin API ${status}: ${message || call.path}`);
  }
  return body;
}

/**
 * One admin call in an EXPLICIT engine dialect. The engine upgrade talks v1 to
 * the store before the swap and v2 after it, whatever the row currently says.
 */
export async function garageAdminAs(ctx: OrgContext, major: GarageMajor, call: GarageCall): Promise<string> {
  const store = await requireStore(ctx);
  return garageAdmin(ctx, { ...store, major }, call);
}

function parseJson<T>(body: string, what: string): T {
  try {
    return JSON.parse(body) as T;
  } catch {
    throw commandRejected(`unexpected ${what} response from the object store`);
  }
}

// ── Attachments (Docker-truth: swarmy.s3.* labels on app services) ────────────

function liveOrgServices(ctx: OrgContext): InvService[] {
  const { services, containers } = ctx.hub.liveInventory(ctx.activeOrgId);
  return buildInventory(services, containers).services;
}

function attachmentsFor(ctx: OrgContext, bucketName: string): BucketAttachmentView[] {
  return liveOrgServices(ctx)
    .filter((s) => s.labels[S3_BUCKET_LABEL] === bucketName)
    .map((s) => ({
      service: s.name,
      stack: s.stack,
      accessKeyId: s.labels[S3_KEY_LABEL] ?? '',
      secretName: s.labels[S3_SECRET_LABEL] ?? '',
    }));
}

// ── Queries ───────────────────────────────────────────────────────────────────

/**
 * The buckets surface: store state + every bucket with usage. `disabled` and
 * `unreachable` are rendered states, not errors — the UI shows an enable CTA.
 */
export async function overview(ctx: OrgContext): Promise<BucketsOverview> {
  const store = await loadStore(ctx);
  if (!store) {
    return { state: 'disabled', endpoint: null, region: 'swarmy', buckets: [] };
  }
  try {
    const listBody = await garageAdmin(ctx, store, { method: 'GET', path: '/bucket?list' });
    const ids = parseBucketIds(parseJson<unknown>(listBody, 'bucket list'));
    if (ids.length === 0) {
      return { state: 'ready', endpoint: garageS3Endpoint(), region: store.region, buckets: [] };
    }
    const node = await storeNode(ctx, store);
    const dump = await ctx.hub.dispatch<RunOnceResult>(
      node.id,
      'container.runOnce',
      adminRunOncePayload(buildBucketDumpScript(), {
        GARAGE_ADMIN_TOKEN: store.adminToken,
        GARAGE_BUCKET_INFO: bucketInfoUrlPrefix(garageAdminRoot(STORE_SERVICE_NAME), store.major),
        GARAGE_BUCKET_IDS: ids.join(' '),
      }),
      { timeoutMs: DISPATCH_TIMEOUT_MS + 15_000 },
    );
    const buckets: BucketSummaryView[] = [];
    const byId = parseBucketDump(dump.output);
    for (const id of ids) {
      const body = byId.get(id);
      if (!body) continue;
      try {
        const { keys: _keys, ...summary } = normalizeBucketInfo(JSON.parse(body));
        buckets.push(summary);
      } catch {
        // one malformed bucket payload must not sink the whole list
      }
    }
    buckets.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { state: 'ready', endpoint: garageS3Endpoint(), region: store.region, buckets };
  } catch (e) {
    return {
      state: 'unreachable',
      endpoint: null,
      region: store.region,
      buckets: [],
      message: e instanceof Error ? e.message : String(e),
    };
  }
}

/** Bucket detail: usage + per-key grants (from Garage) + attachments (labels). */
export async function getBucket(ctx: OrgContext, bucketId: string): Promise<BucketDetailView> {
  const store = await requireStore(ctx);
  const body = await garageAdmin(ctx, store, {
    method: 'GET',
    path: `/bucket?id=${encodeURIComponent(bucketId)}`,
  });
  const info = normalizeBucketInfo(parseJson<unknown>(body, 'bucket info'));
  if (!info.id) throw notFound('bucket', bucketId);
  return { ...info, attachments: attachmentsFor(ctx, info.name) };
}

/** All access keys in the store (ids + names only — secrets are never listed). */
export async function listKeys(ctx: OrgContext): Promise<BucketKeysView> {
  const store = await loadStore(ctx);
  if (!store) return { state: 'disabled', keys: [] };
  try {
    const body = await garageAdmin(ctx, store, { method: 'GET', path: '/key?list' });
    const raw = parseJson<Array<{ id?: string; name?: string }>>(body, 'key list');
    const keys: StorageAccessKeyView[] = (Array.isArray(raw) ? raw : [])
      .filter((k) => typeof k.id === 'string')
      .map((k) => {
        const purpose = platformKeyPurpose(k.name);
        return { id: k.id as string, name: k.name ?? '', platform: purpose !== null, usedBy: purpose?.usedBy ?? null };
      })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { state: 'ready', keys };
  } catch {
    return { state: 'unreachable', keys: [] };
  }
}

// ── Mutations ─────────────────────────────────────────────────────────────────

export async function createBucket(
  ctx: OrgContext,
  input: CreateBucketInput,
): Promise<BucketSummaryView> {
  const store = await requireStore(ctx);
  const body = await garageAdmin(ctx, store, {
    method: 'POST',
    path: '/bucket',
    body: JSON.stringify({ globalAlias: input.name }),
  });
  const { keys: _keys, ...summary } = normalizeBucketInfo(parseJson<unknown>(body, 'bucket'));
  await writeAudit(ctx, {
    action: 'buckets.create',
    targetType: 'bucket',
    targetId: summary.id,
    metadata: { name: input.name },
  });
  return summary;
}

/**
 * The bucket called `name`, when one exists: a template run retried from its
 * failed step reuses the bucket an earlier run of it made (DR-060) instead of
 * failing on the name. Null when there is none (the caller creates it).
 */
export async function findBucketByName(ctx: OrgContext, name: string): Promise<{ id: string; name: string } | null> {
  const store = await requireStore(ctx);
  const listBody = await garageAdmin(ctx, store, { method: 'GET', path: '/bucket?list' });
  const id = findBucketIdByAlias(parseJson<unknown>(listBody, 'bucket list'), name);
  return id ? { id, name } : null;
}

/** Delete a bucket — refused while it still holds objects (clear guard first). */
export async function deleteBucket(
  ctx: OrgContext,
  bucketId: string,
): Promise<{ id: string; removed: true }> {
  const store = await requireStore(ctx);
  const info = await getBucket(ctx, bucketId);
  if (info.objects > 0) {
    throw commandRejected(
      `bucket "${info.name}" still holds ${info.objects} object(s) — empty it before deleting`,
    );
  }
  if (info.attachments.length > 0) {
    throw commandRejected(
      `bucket "${info.name}" is attached to ${info.attachments
        .map((a) => a.service)
        .join(', ')} — detach first`,
    );
  }
  await garageAdmin(ctx, store, {
    method: 'DELETE',
    path: `/bucket?id=${encodeURIComponent(bucketId)}`,
  });
  // Its edge route (if it was MESH/PUBLIC) goes with it; the ingress reconcile
  // drops the path from the allowlist on its next tick.
  await bucketAccessRepo.remove(ctx, ctx.activeOrgId, bucketId).catch(() => undefined);
  await writeAudit(ctx, {
    action: 'buckets.delete',
    targetType: 'bucket',
    targetId: bucketId,
    metadata: { name: info.name },
  });
  return { id: bucketId, removed: true };
}

/** Mint a key in Garage (no audit — the callers record their own action). */
async function mintKey(
  ctx: OrgContext,
  store: StoreHandle,
  name: string,
): Promise<BucketKeyCreatedView> {
  const body = await garageAdmin(ctx, store, {
    method: 'POST',
    path: '/key',
    body: JSON.stringify({ name }),
  });
  const raw = parseJson<{ accessKeyId?: string; secretAccessKey?: string; name?: string }>(
    body,
    'key',
  );
  if (!raw.accessKeyId || !raw.secretAccessKey) {
    throw commandRejected('object store did not return a key');
  }
  noteMinted(raw.accessKeyId);
  return {
    accessKeyId: raw.accessKeyId,
    secretAccessKey: raw.secretAccessKey,
    name: raw.name ?? name,
  };
}

/**
 * Mint an access key. The secret is returned ONCE here and never persisted
 * controller-side — Garage will not reveal it again.
 */
export async function createKey(ctx: OrgContext, name: string): Promise<BucketKeyCreatedView> {
  const store = await requireStore(ctx);
  const key = await mintKey(ctx, store, name);
  await writeAudit(ctx, {
    action: 'buckets.createKey',
    targetType: 'bucketKey',
    targetId: key.accessKeyId,
    metadata: { name },
  });
  return key;
}

/**
 * A person minting a key (the `buckets.createKey` route). The `swarmy-` prefix
 * is reserved for keys swarmy manages — see `platform-keys.ts`.
 */
export async function createUserKey(ctx: OrgContext, name: string): Promise<BucketKeyCreatedView> {
  const reserved = reservedKeyNameReason(name);
  if (reserved) throw new TRPCError({ code: 'BAD_REQUEST', message: reserved });
  return createKey(ctx, name);
}

/**
 * Refuse a person's delete/rotate of a key swarmy depends on (QA-081). FORBIDDEN,
 * not a soft rejection: removing it silently breaks backups, cert sync, …
 */
export function assertNotPlatformKey(
  key: { accessKeyId: string; name?: string | null },
  action: 'delete' | 'rotate',
): void {
  const purpose = platformKeyPurpose(key.name);
  if (!purpose) return;
  throw new TRPCError({
    code: 'FORBIDDEN',
    message: `key "${key.name}" (${key.accessKeyId}) is used by swarmy for: ${purpose.usedBy}. swarmy manages it — it can't be ${action === 'delete' ? 'deleted' : 'rotated'} here.`,
  });
}

/** The key's Garage name (throws when the key does not exist). */
async function keyName(ctx: OrgContext, store: StoreHandle, accessKeyId: string): Promise<string> {
  const body = await garageAdmin(ctx, store, {
    method: 'GET',
    path: `/key?id=${encodeURIComponent(accessKeyId)}`,
  });
  return parseJson<{ name?: string }>(body, 'key').name ?? '';
}

export async function deleteKey(
  ctx: OrgContext,
  accessKeyId: string,
): Promise<{ accessKeyId: string; removed: true }> {
  const store = await requireStore(ctx);
  assertNotPlatformKey({ accessKeyId, name: await keyName(ctx, store, accessKeyId) }, 'delete');
  const inUse = liveOrgServices(ctx).filter((s) => s.labels[S3_KEY_LABEL] === accessKeyId);
  if (inUse.length > 0) {
    throw commandRejected(
      `key ${accessKeyId} is used by ${inUse.map((s) => s.name).join(', ')} — detach first`,
    );
  }
  await garageAdmin(ctx, store, {
    method: 'DELETE',
    path: `/key?id=${encodeURIComponent(accessKeyId)}`,
  });
  await writeAudit(ctx, {
    action: 'buckets.deleteKey',
    targetType: 'bucketKey',
    targetId: accessKeyId,
  });
  return { accessKeyId, removed: true };
}

/** Garage `GetKeyInfo` — the fields rotation consumes. */
interface GarageKeyInfo {
  name?: string;
  accessKeyId?: string;
  buckets?: Array<{
    id?: string;
    globalAliases?: string[];
    permissions?: { read?: boolean; write?: boolean; owner?: boolean };
  }>;
}

export interface RotateKeyResult {
  oldAccessKeyId: string;
  /** The replacement key id (grants identical to the old key's). */
  accessKeyId: string;
  name: string;
  /** App services re-deployed onto the new key + rotated Docker secret. */
  redeployed: string[];
  /**
   * The new secret — returned ONCE, and only when no attachment consumed it
   * (attached rotations land the secret straight in the Docker secret).
   */
  secretAccessKey: string | null;
}

/**
 * Rotate an access key: mint a replacement with identical bucket grants, swap
 * every attached app onto it (new versioned Docker secret + redeploy, the
 * secret-family pattern from `secretsMgr.service.ts`), then retire the old
 * Garage key. The old credential is dead when this returns.
 */
export async function rotateAccessKey(
  ctx: OrgContext,
  accessKeyId: string,
): Promise<RotateKeyResult> {
  const store = await requireStore(ctx);
  const infoBody = await garageAdmin(ctx, store, {
    method: 'GET',
    path: `/key?id=${encodeURIComponent(accessKeyId)}`,
  });
  const info = parseJson<GarageKeyInfo>(infoBody, 'key info');
  const name = info.name ?? '';
  assertNotPlatformKey({ accessKeyId, name }, 'rotate');

  // 1. Replacement key, same display name, identical grants.
  const next = await mintKey(ctx, store, name || `rotated-${accessKeyId}`);
  for (const b of info.buckets ?? []) {
    if (typeof b.id !== 'string' || !b.id) continue;
    await garageAdmin(ctx, store, {
      method: 'POST',
      path: '/bucket/allow',
      body: buildGrantBody(b.id, next.accessKeyId, {
        read: Boolean(b.permissions?.read),
        write: Boolean(b.permissions?.write),
        owner: Boolean(b.permissions?.owner),
      }),
    });
  }

  // 2. Re-wire attached apps: versioned Docker secret + redeploy (env + labels).
  const attached = liveOrgServices(ctx).filter((s) => s.labels[S3_KEY_LABEL] === accessKeyId);
  const redeployed: string[] = [];
  if (attached.length > 0) {
    const node = await resolveManagerNode(ctx);
    for (const app of attached) {
      const bucketName = app.labels[S3_BUCKET_LABEL] ?? '';
      const oldSecretName = app.labels[S3_SECRET_LABEL] ?? attachSecretName(app.name, bucketName);
      const { family, name: newSecretName } = rotatedSecretName(oldSecretName);
      const dataB64 = Buffer.from(next.secretAccessKey, 'utf8').toString('base64');
      try {
        try {
          await ctx.hub.dispatch(node.id, 'secret.create', {
            name: newSecretName,
            dataB64,
            labels: { 'swarmy.managed': 'true', [S3_BUCKET_LABEL]: bucketName },
          });
        } catch (e) {
          if (!/already exists|conflict/i.test(e instanceof Error ? e.message : String(e))) throw e;
          await ctx.hub.dispatch(node.id, 'secret.remove', { name: newSecretName });
          await ctx.hub.dispatch(node.id, 'secret.create', {
            name: newSecretName,
            dataB64,
            labels: { 'swarmy.managed': 'true', [S3_BUCKET_LABEL]: bucketName },
          });
        }

        // One-aspect patch over the FULL live spec: swap this family's secret
        // version (target = family keeps the mount path stable across every
        // rotation) + the key-id env/labels; volumes/command/placement survive.
        await patchLiveService(
          ctx,
          app,
          {
            setEnv: {
              S3_ACCESS_KEY_ID: next.accessKeyId,
              S3_SECRET_ACCESS_KEY_FILE: `/run/secrets/${family}`,
            },
            removeSecrets: (n) =>
              n === newSecretName || n === oldSecretName || parsePhysicalSecretName(n)?.family === family,
            addSecrets: [{ source: newSecretName, target: family }],
            addNetworks: withStoreNetwork([]),
            setLabels: {
              ...(app.stack !== UNGROUPED ? { [STACK_LABEL]: app.stack } : {}),
              [S3_KEY_LABEL]: next.accessKeyId,
              [S3_SECRET_LABEL]: newSecretName,
            },
          },
          { nodeId: node.id },
        );
      } catch (e) {
        throw mapDispatchError(e);
      }
      redeployed.push(app.name);
      // Best-effort: the redeploy already moved the app off the old secret.
      await ctx.hub
        .dispatch(node.id, 'secret.remove', { name: oldSecretName })
        .catch(() => undefined);
    }
  }

  // 3. Retire the old key — apps are already off it.
  await garageAdmin(ctx, store, {
    method: 'DELETE',
    path: `/key?id=${encodeURIComponent(accessKeyId)}`,
  });

  await writeAudit(ctx, {
    action: 'buckets.rotateKey',
    targetType: 'bucketKey',
    targetId: next.accessKeyId,
    metadata: { oldAccessKeyId: accessKeyId, name, redeployed },
  });
  return {
    oldAccessKeyId: accessKeyId,
    accessKeyId: next.accessKeyId,
    name: next.name,
    redeployed: redeployed.sort(),
    secretAccessKey: attached.length === 0 ? next.secretAccessKey : null,
  };
}

// ── Presigned URLs ────────────────────────────────────────────────────────────

/** Display name of the controller-held key that signs presigned URLs. */
export const PRESIGN_KEY_NAME = 'swarmy-presign';

/**
 * The controller-held signing key (the ONE credential the DB may hold, as
 * encrypted `*Ref` columns on the StorageCluster row — same pattern as the
 * admin token). Minted lazily on first presign.
 */
export async function ensurePresignKey(
  ctx: OrgContext,
  store: StoreHandle,
): Promise<{ accessKeyId: string; secretAccessKey: string }> {
  const row = await storageClusterRepo.find(ctx, ctx.activeOrgId);
  if (!row) throw notFound('storage cluster', ctx.activeOrgId);
  if (row.accessKeyRef && row.secretKeyRef) {
    return {
      accessKeyId: decryptSecret(row.accessKeyRef),
      secretAccessKey: decryptSecret(row.secretKeyRef),
    };
  }
  const key = await mintKey(ctx, store, PRESIGN_KEY_NAME);
  await storageClusterRepo.update(ctx, ctx.activeOrgId, {
    accessKeyRef: encryptSecret(key.accessKeyId),
    secretKeyRef: encryptSecret(key.secretAccessKey),
  });
  await retireSupersededSystemKeys(ctx, PRESIGN_KEY_NAME, key.accessKeyId);
  return { accessKeyId: key.accessKeyId, secretAccessKey: key.secretAccessKey };
}

/**
 * Grant the signing key what a call on this bucket needs, on demand: read +
 * write for object links and lifecycle rules, plus owner for CORS rules
 * (Garage gates `?cors` on owner). The key's secret never leaves the
 * controller, and a presigned URL authorizes only the one call it signs, so
 * owner here widens nothing a link holder can do. No call when already held.
 */
export async function ensurePresignGrant(
  ctx: OrgContext,
  store: StoreHandle,
  bucket: Pick<BucketDetailView, 'id' | 'keys'>,
  accessKeyId: string,
  need: { owner: boolean },
): Promise<void> {
  const held = bucket.keys.find((k) => k.accessKeyId === accessKeyId)?.permissions;
  if (held?.read && held.write && (!need.owner || held.owner)) return;
  await garageAdmin(ctx, store, {
    method: 'POST',
    path: '/bucket/allow',
    body: buildGrantBody(bucket.id, accessKeyId, { read: true, write: true, owner: need.owner }),
  });
}

export interface PresignUrlInput {
  bucketId: string;
  key: string;
  method: 'GET' | 'PUT';
  expiresSeconds: number;
  /**
   * S3 origin the URL is signed for (SigV4 covers the Host). Default: the
   * in-cluster endpoint. The router passes the bucket's public / mesh origin
   * when it is exposed, so the link works where it will actually be opened.
   */
  endpoint?: string;
}

export interface PresignedUrlView {
  url: string;
  bucket: string;
  key: string;
  method: 'GET' | 'PUT';
  expiresAt: string;
}

/**
 * Mint a time-limited presigned GET/PUT URL for one object. Signing is the
 * pure SigV4 presigner (`s3-presign.ts`); the signing key is the cluster's
 * controller-held presign key, granted read+write on the bucket on demand.
 */
export async function presignObjectUrl(
  ctx: OrgContext,
  input: PresignUrlInput,
): Promise<PresignedUrlView> {
  if (input.expiresSeconds < 1 || input.expiresSeconds > MAX_PRESIGN_EXPIRES_SECONDS) {
    throw commandRejected(`expiry must be between 1s and ${MAX_PRESIGN_EXPIRES_SECONDS}s (7 days)`);
  }
  const store = await requireStore(ctx);
  // Also proves the bucket belongs to THIS org's store (404 otherwise).
  const bucket = await getBucket(ctx, input.bucketId);
  const creds = await ensurePresignKey(ctx, store);
  await ensurePresignGrant(ctx, store, bucket, creds.accessKeyId, { owner: false });

  const now = new Date();
  const url = presignS3Url({
    endpoint: input.endpoint ?? garageS3Endpoint(),
    region: store.region,
    bucket: bucket.name,
    key: input.key,
    accessKeyId: creds.accessKeyId,
    secretAccessKey: creds.secretAccessKey,
    method: input.method,
    expiresSeconds: input.expiresSeconds,
    now,
  });
  await writeAudit(ctx, {
    action: 'buckets.presign',
    targetType: 'bucket',
    targetId: bucket.id,
    metadata: {
      key: input.key,
      method: input.method,
      expiresSeconds: input.expiresSeconds,
      endpoint: input.endpoint ?? 'internal',
    },
  });
  return {
    url,
    bucket: bucket.name,
    key: input.key,
    method: input.method,
    expiresAt: new Date(now.getTime() + input.expiresSeconds * 1000).toISOString(),
  };
}

export async function grantKeyOnBucket(
  ctx: OrgContext,
  input: GrantKeyOnBucketInput,
): Promise<{ bucketId: string; accessKeyId: string; mode: 'allow' | 'deny' }> {
  const store = await requireStore(ctx);
  await garageAdmin(ctx, store, {
    method: 'POST',
    path: `/bucket/${input.mode}`,
    body: buildGrantBody(input.bucketId, input.accessKeyId, input.permissions),
  });
  await writeAudit(ctx, {
    action: 'buckets.grantKey',
    targetType: 'bucket',
    targetId: input.bucketId,
    metadata: { accessKeyId: input.accessKeyId, mode: input.mode, permissions: input.permissions },
  });
  return { bucketId: input.bucketId, accessKeyId: input.accessKeyId, mode: input.mode };
}

export async function setQuota(
  ctx: OrgContext,
  input: SetBucketQuotaInput,
): Promise<BucketSummaryView> {
  const store = await requireStore(ctx);
  const body = await garageAdmin(ctx, store, {
    method: 'PUT',
    path: `/bucket?id=${encodeURIComponent(input.bucketId)}`,
    body: buildQuotaBody({ maxSizeBytes: input.maxSizeBytes, maxObjects: input.maxObjects }),
  });
  const { keys: _keys, ...summary } = normalizeBucketInfo(parseJson<unknown>(body, 'bucket'));
  await writeAudit(ctx, {
    action: 'buckets.setQuota',
    targetType: 'bucket',
    targetId: input.bucketId,
    metadata: { maxSizeBytes: input.maxSizeBytes, maxObjects: input.maxObjects },
  });
  return summary;
}

/** Toggle static-website serving (OFF by default; ON makes objects public). */
export async function setWebsite(
  ctx: OrgContext,
  input: SetBucketWebsiteInput,
): Promise<BucketSummaryView> {
  const store = await requireStore(ctx);
  const body = await garageAdmin(ctx, store, {
    method: 'PUT',
    path: `/bucket?id=${encodeURIComponent(input.bucketId)}`,
    body: buildWebsiteBody(input),
  });
  const { keys: _keys, ...summary } = normalizeBucketInfo(parseJson<unknown>(body, 'bucket'));
  await writeAudit(ctx, {
    action: 'buckets.setWebsite',
    targetType: 'bucket',
    targetId: input.bucketId,
    metadata: { enabled: input.enabled },
  });
  return summary;
}

/**
 * Wire an app service to a bucket: mint a bucket-scoped key (read+write, not
 * owner), store its secret as a Docker secret, and redeploy the app with the
 * `S3_*` env + secret ref + `swarmy.s3.*` labels. Mirrors manageddb
 * injectConnection: patches the FULL live spec (`patchLiveService`), so the
 * app's volumes/command/placement survive the redeploy. `publicEndpoint` (the
 * org's public S3 endpoint, `public-s3.ts#publicS3EndpointFor`) becomes
 * `S3_PUBLIC_ENDPOINT` for the app's own browser-facing presigned links.
 */
export async function attachToService(
  ctx: OrgContext,
  input: AttachBucketInput,
  opts: { publicEndpoint?: string | null } = {},
): Promise<BucketAttachResult> {
  const publicEndpoint = opts.publicEndpoint ?? null;
  const store = await requireStore(ctx);
  const bucket = await getBucket(ctx, input.bucketId);

  const app = liveOrgServices(ctx).find(
    (s) => s.id === input.appService || s.name === input.appService,
  );
  if (!app) throw notFound('service', input.appService);
  if (app.labels[S3_BUCKET_LABEL]) {
    throw commandRejected(
      `service "${app.name}" is already attached to bucket "${app.labels[S3_BUCKET_LABEL]}" — detach first`,
    );
  }

  // 1. Bucket-scoped key. The secret exists in memory only until it becomes a Docker secret.
  const key = await createKey(ctx, attachKeyName(app.name, bucket.name));
  await grantKeyOnBucket(ctx, {
    bucketId: bucket.id,
    accessKeyId: key.accessKeyId,
    permissions: { read: true, write: true, owner: false },
    mode: 'allow',
  });

  // 2. Docker secret (replace a stale one from a previous attach if present).
  const secretName = attachSecretName(app.name, bucket.name);
  const dataB64 = Buffer.from(key.secretAccessKey, 'utf8').toString('base64');
  const secretLabels = { 'swarmy.managed': 'true', [S3_BUCKET_LABEL]: bucket.name };
  const node = await resolveManagerNode(ctx);
  try {
    try {
      await ctx.hub.dispatch(node.id, 'secret.create', {
        name: secretName,
        dataB64,
        labels: secretLabels,
      });
    } catch (e) {
      if (!/already exists|conflict/i.test(e instanceof Error ? e.message : String(e))) throw e;
      await ctx.hub.dispatch(node.id, 'secret.remove', { name: secretName });
      await ctx.hub.dispatch(node.id, 'secret.create', {
        name: secretName,
        dataB64,
        labels: secretLabels,
      });
    }

    // 3. Patch the app's FULL live spec: merged env + secret ref + wiring
    //    labels, and join the store overlay so `swarmy-garage:3900` resolves.
    await patchLiveService(
      ctx,
      app,
      {
        setEnv: buildAttachEnv({
          endpoint: garageS3Endpoint(),
          region: store.region,
          bucket: bucket.name,
          accessKeyId: key.accessKeyId,
          secretName,
          publicEndpoint,
        }),
        addSecrets: [{ source: secretName }],
        addNetworks: withStoreNetwork([]),
        setLabels: {
          ...(app.stack !== UNGROUPED ? { [STACK_LABEL]: app.stack } : {}),
          [S3_BUCKET_LABEL]: bucket.name,
          [S3_KEY_LABEL]: key.accessKeyId,
          [S3_SECRET_LABEL]: secretName,
        },
      },
      { nodeId: node.id },
    );
  } catch (e) {
    throw mapDispatchError(e);
  }

  await writeAudit(ctx, {
    action: 'buckets.attach',
    targetType: 'bucket',
    targetId: bucket.id,
    metadata: { appService: app.name, bucket: bucket.name, accessKeyId: key.accessKeyId, publicEndpoint },
  });
  return {
    appService: app.name,
    bucket: bucket.name,
    accessKeyId: key.accessKeyId,
    secretName,
    endpoint: garageS3Endpoint(),
    publicEndpoint,
    region: store.region,
  };
}

/** Unwire an app: drop the S3 env + secret ref + labels, then retire the key. */
export async function detach(
  ctx: OrgContext,
  appService: string,
): Promise<{ appService: string; bucket: string; detached: true }> {
  const store = await requireStore(ctx);
  const app = liveOrgServices(ctx).find((s) => s.id === appService || s.name === appService);
  if (!app) throw notFound('service', appService);
  const bucketName = app.labels[S3_BUCKET_LABEL];
  if (!bucketName) throw commandRejected(`service "${app.name}" has no bucket attached`);
  const accessKeyId = app.labels[S3_KEY_LABEL] ?? '';
  const secretName = app.labels[S3_SECRET_LABEL] ?? attachSecretName(app.name, bucketName);

  const node = await resolveManagerNode(ctx);
  await patchLiveService(
    ctx,
    app,
    {
      removeEnv: [...ATTACH_ENV_KEYS],
      removeSecrets: [secretName],
      removeLabels: [S3_BUCKET_LABEL, S3_KEY_LABEL, S3_SECRET_LABEL],
      ...(keepsSharedNetworkAfterDetach(app) ? {} : { removeNetworks: [GARAGE_NETWORK] }),
    },
    { nodeId: node.id },
  );
  // Best-effort cleanup: the redeploy already cut access; failures must not block.
  await ctx.hub.dispatch(node.id, 'secret.remove', { name: secretName }).catch(() => undefined);
  if (accessKeyId) {
    await garageAdmin(ctx, store, {
      method: 'DELETE',
      path: `/key?id=${encodeURIComponent(accessKeyId)}`,
    }).catch(() => undefined);
  }

  await writeAudit(ctx, {
    action: 'buckets.detach',
    targetType: 'bucket',
    targetId: bucketName,
    metadata: { appService: app.name, accessKeyId },
  });
  return { appService: app.name, bucket: bucketName, detached: true };
}

// ── swarmy-internal buckets (platform plumbing, e.g. the edge cert store) ─────

/** Id of the bucket whose global aliases include `alias` in `GET /v1/bucket?list` JSON. Pure. */
export function findBucketIdByAlias(listJson: unknown, alias: string): string | undefined {
  if (!Array.isArray(listJson)) return undefined;
  for (const b of listJson) {
    if (!b || typeof b !== 'object') continue;
    const { id, globalAliases } = b as { id?: unknown; globalAliases?: unknown };
    if (typeof id === 'string' && Array.isArray(globalAliases) && globalAliases.includes(alias)) {
      return id;
    }
  }
  return undefined;
}

/** Whether the org's replicated object store is on (+ its SigV4 region). No Garage call. */
export async function objectStoreState(
  ctx: OrgContext,
): Promise<{ enabled: false } | { enabled: true; region: string; endpoint: string }> {
  // Same predicate as loadStore, without decrypting the admin token.
  const row = await storageClusterRepo.find(ctx, ctx.activeOrgId);
  if (!row || !row.enabled || row.driver === 'NONE' || !row.adminTokenRef) return { enabled: false };
  return { enabled: true, region: row.region, endpoint: garageS3Endpoint() };
}

export interface SystemBucketCredential {
  bucketId: string;
  bucket: string;
  accessKeyId: string;
  /** Returned ONCE — the caller must put it straight into a Docker secret. */
  secretAccessKey: string;
  region: string;
  endpoint: string;
}

/**
 * Ensure a swarmy-internal bucket exists (found by alias, else created) and mint
 * a key granted read+write on it — never owner, never any other bucket. The
 * bucket half is idempotent; a NEW key is minted on every call, so callers call
 * this only when they hold no usable credential. The secret is returned once
 * and never persisted controller-side (same contract as {@link createKey}).
 */
export async function provisionSystemBucketKey(
  ctx: OrgContext,
  input: { bucket: string; keyName: string },
): Promise<SystemBucketCredential> {
  const store = await requireStore(ctx);
  const listBody = await garageAdmin(ctx, store, { method: 'GET', path: '/bucket?list' });
  let bucketId = findBucketIdByAlias(parseJson<unknown>(listBody, 'bucket list'), input.bucket);
  if (!bucketId) {
    const body = await garageAdmin(ctx, store, {
      method: 'POST',
      path: '/bucket',
      body: JSON.stringify({ globalAlias: input.bucket }),
    });
    bucketId = normalizeBucketInfo(parseJson<unknown>(body, 'bucket')).id;
    if (!bucketId) throw commandRejected('object store did not return a bucket id');
  }
  const key = await mintKey(ctx, store, input.keyName);
  await garageAdmin(ctx, store, {
    method: 'POST',
    path: '/bucket/allow',
    body: buildGrantBody(bucketId, key.accessKeyId, { read: true, write: true, owner: false }),
  });
  await writeAudit(ctx, {
    action: 'buckets.provisionSystemKey',
    targetType: 'bucket',
    targetId: bucketId,
    metadata: { bucket: input.bucket, accessKeyId: key.accessKeyId, keyName: input.keyName },
  });
  return {
    bucketId,
    bucket: input.bucket,
    accessKeyId: key.accessKeyId,
    secretAccessKey: key.secretAccessKey,
    region: store.region,
    endpoint: garageS3Endpoint(),
  };
}

/** Best-effort revoke of a swarmy-internal key (a superseded credential). Never throws. */
export async function revokeSystemKey(ctx: OrgContext, accessKeyId: string): Promise<void> {
  const store = await loadStore(ctx);
  if (!store) return;
  await garageAdmin(ctx, store, {
    method: 'DELETE',
    path: `/key?id=${encodeURIComponent(accessKeyId)}`,
  }).catch(() => undefined);
}

// ── Platform keys: one per purpose (QA-081) ───────────────────────────────────

/** Keys this process minted, by id → ms. Never garbage-collected inside the grace window. */
const recentMints = new Map<string, number>();

function noteMinted(accessKeyId: string, now = Date.now()): void {
  recentMints.set(accessKeyId, now);
  // Bounded: drop entries well past any grace window.
  for (const [id, at] of recentMints) if (now - at > 60 * 60_000) recentMints.delete(id);
}

/** Test hook. */
export function _recentMintsForTest(): Map<string, number> {
  return recentMints;
}

/** All keys (id + name + Garage creation time when the engine reports one). */
async function listGcKeys(ctx: OrgContext, store: StoreHandle): Promise<GcKey[]> {
  const body = await garageAdmin(ctx, store, { method: 'GET', path: '/key?list' });
  const raw = parseJson<Array<{ id?: string; name?: string; created?: string }>>(body, 'key list');
  return (Array.isArray(raw) ? raw : [])
    .filter((k) => typeof k.id === 'string')
    .map((k) => {
      const created = k.created ? Date.parse(k.created) : Number.NaN;
      return { id: k.id as string, name: k.name ?? '', ...(Number.isFinite(created) ? { createdAt: created } : {}) };
    });
}

/**
 * Rotate in place: once a consumer has PERSISTED its new platform key, delete
 * the same-named keys it superseded (older mints, a lost credential's key).
 * Keys inside the grace window are left for the reconcile GC — they may be a
 * concurrent caller's not-yet-persisted mint. Best-effort; never throws.
 */
export async function retireSupersededSystemKeys(
  ctx: OrgContext,
  keyName: string,
  keepAccessKeyId: string,
  now = Date.now(),
): Promise<string[]> {
  const store = await loadStore(ctx).catch(() => null);
  if (!store) return [];
  const keys = await listGcKeys(ctx, store).catch(() => [] as GcKey[]);
  const stale = keys.filter((k) => k.name === keyName && k.id !== keepAccessKeyId);
  // Same rules as the GC, with the in-use set = the key just persisted.
  const purpose = platformKeyPurpose(keyName);
  if (!purpose) return [];
  const doomed = planPlatformKeyGc(stale, { [purpose.id]: [keepAccessKeyId] }, recentMints, now);
  return deletePlatformKeys(ctx, store, doomed, 'superseded');
}

/**
 * Reconcile-side GC: delete every platform key its consumer no longer holds.
 * `inUse[purpose]` = the key ids that purpose's consumer has persisted
 * (null = couldn't tell → that purpose is skipped). Returns the deleted ids.
 */
export async function gcPlatformKeysWith(
  ctx: OrgContext,
  inUse: Parameters<typeof planPlatformKeyGc>[1],
  now = Date.now(),
): Promise<string[]> {
  const store = await loadStore(ctx);
  if (!store) return [];
  const keys = await listGcKeys(ctx, store);
  return deletePlatformKeys(ctx, store, planPlatformKeyGc(keys, inUse, recentMints, now), 'unused');
}

async function deletePlatformKeys(
  ctx: OrgContext,
  store: StoreHandle,
  keys: readonly GcKey[],
  reason: 'superseded' | 'unused',
): Promise<string[]> {
  const removed: string[] = [];
  for (const k of keys) {
    try {
      await garageAdmin(ctx, store, { method: 'DELETE', path: `/key?id=${encodeURIComponent(k.id)}` });
      removed.push(k.id);
      await writeAudit(ctx, {
        action: 'buckets.retireSystemKey',
        targetType: 'bucketKey',
        targetId: k.id,
        metadata: { name: k.name, reason },
      }).catch(() => undefined);
    } catch {
      // best-effort — the next reconcile retries
    }
  }
  return removed;
}
