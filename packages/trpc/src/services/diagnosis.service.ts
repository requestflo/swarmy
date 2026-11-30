import {
  brokenParts,
  buildInventory,
  DEFAULT_DIAGNOSIS_SETTINGS,
  diagnoseApp,
  tailLines,
  type AppDiagnosis,
  type DiagnosisPart,
  type DiagnosisSettings,
  type InvService,
  type LogLine,
} from '@swarmy/core';
import type { ServiceSpec, SwarmServiceInfo } from '@swarmy/core/protocol';
import type { OrgContext } from '../context';
import { notFound } from '../errors';
import { collectServiceLogs } from './devx.service';
import { resolveManagerNode } from './dispatch.service';
import { listReleases } from './releases.service';
import { serviceHealthProbes } from './service-health.service';
import { liveServiceSpec } from './service-patch';

/**
 * "Why is my app down?" (BR-106, BR-107) — the thin gatherer in front of the
 * pure rules in `@swarmy/core` `diagnosis.ts`. It reads only what exists
 * without the telemetry suite: the live inventory (task error, failures,
 * copies), each broken part's live spec (memory limit, variable NAMES,
 * health check) and last printed lines through the agent's existing log
 * path, Docker's health probes off the container snapshots, and the app's
 * releases. Nothing is stored; every read is scoped to the caller's org
 * (BR-009). Each read is best-effort: a part whose spec or logs can't be read
 * is still diagnosed from what is known. No AI model is used (BR-111).
 */

function shortName(name: string, stack: string): string {
  return name.startsWith(`${stack}_`) ? name.slice(stack.length + 1) : name;
}

function baseOf(s: InvService, raw: SwarmServiceInfo | undefined, stack: string): DiagnosisPart {
  return {
    id: s.id,
    name: s.name,
    short: shortName(s.name, stack),
    status: s.status,
    replicas: s.replicas,
    image: s.image,
    ...(s.lastError ? { lastError: s.lastError } : {}),
    ...(s.lastErrorAt ? { lastErrorAt: s.lastErrorAt } : {}),
    ...(raw?.taskHealth ? { recentFailures: raw.taskHealth.recentFailures } : {}),
    ...(raw?.taskHealth?.failingSince ? { failingSince: raw.taskHealth.failingSince } : {}),
  };
}

/** Docker's health record for the part's newest copy with a check (an unhealthy one first). */
function healthOf(ctx: OrgContext, serviceId: string): DiagnosisPart['health'] {
  const v = serviceHealthProbes(ctx, serviceId);
  const copy = v.copies.find((c) => c.status === 'unhealthy') ?? v.copies[0];
  if (!copy) return null;
  const failed = [...copy.probes].reverse().find((p) => p.exitCode !== 0);
  return {
    status: copy.status,
    failingStreak: copy.failingStreak,
    test: v.test,
    lastFailure: failed ? { exitCode: failed.exitCode, ...(failed.output ? { output: failed.output } : {}) } : null,
  };
}

interface PartReads {
  spec: ServiceSpec | null;
  logs: LogLine[] | null;
}

/**
 * The agent reads (inspect + last lines) per org, part and spec version,
 * kept for `readCacheMs`, so several people looking at one app don't each
 * send them. The spec version is the service's `updatedAt` in the live
 * inventory, so any change to the service (a fix just applied) misses the
 * cache and the card never offers the same fix twice. Keyed by org first:
 * one org never sees another's reads (BR-009).
 */
const reads = new Map<string, { at: number; value: Promise<PartReads> }>();

/** Forget every kept read (tests). */
export function clearDiagnosisReads(): void {
  reads.clear();
}

function partReads(
  ctx: OrgContext,
  nodeId: string | null,
  s: InvService,
  specVersion: number,
  settings: DiagnosisSettings,
): Promise<PartReads> {
  const now = Date.now();
  for (const [k, v] of reads) if (now - v.at >= settings.readCacheMs) reads.delete(k);
  const key = `${ctx.activeOrgId}:${s.id}:${specVersion}`;
  const hit = reads.get(key);
  if (hit) return hit.value;
  // Both reads are best-effort, so the kept promise never rejects.
  const value = Promise.all([
    nodeId ? liveServiceSpec(ctx, nodeId, s).catch(() => null) : Promise.resolve(null),
    collectServiceLogs(ctx, { id: s.id, tail: settings.logTailLines }, settings.logReadTimeoutMs).catch(() => null),
  ]).then(([spec, logs]) => ({ spec, logs }));
  if (settings.readCacheMs > 0) reads.set(key, { at: now, value });
  return value;
}

async function readPart(
  ctx: OrgContext,
  nodeId: string | null,
  s: InvService,
  base: DiagnosisPart,
  specVersion: number,
  settings: DiagnosisSettings,
): Promise<DiagnosisPart> {
  const { spec, logs } = await partReads(ctx, nodeId, s, specVersion, settings);
  let health: DiagnosisPart['health'] = null;
  try {
    health = healthOf(ctx, s.id);
  } catch {
    health = null;
  }
  return {
    ...base,
    ...(spec
      ? {
          memoryLimitBytes: spec.resources?.limits?.memoryBytes ?? null,
          cpuLimit: spec.resources?.limits?.cpus ?? null,
          // Names only: a value never leaves this function (BR-010).
          envKeys: [...Object.keys(spec.env ?? {}), ...(spec.secretEnv ?? [])],
          // What the check runs, even when no copy is up to report probes.
          healthcheckTest: spec.healthcheck?.disable ? null : (spec.healthcheck?.test ?? null),
        }
      : {}),
    health,
    ...(logs ? { logTail: tailLines(logs.map((l) => l.message), settings.logTailLines) } : {}),
  };
}

/**
 * The app's diagnosis, or null when none of its parts is failing or degraded.
 * Unknown app ⇒ NOT_FOUND (only the caller's org's inventory is searched).
 */
export async function diagnoseAppDown(
  ctx: OrgContext,
  input: { stack: string },
  settings: DiagnosisSettings = DEFAULT_DIAGNOSIS_SETTINGS,
): Promise<AppDiagnosis | null> {
  const { services: raw, containers } = ctx.hub.liveInventory(ctx.activeOrgId);
  const inv = buildInventory(raw, containers).services.filter((s) => s.stack === input.stack);
  if (inv.length === 0) throw notFound('app', input.stack);
  const rawById = new Map(raw.map((r) => [r.id, r]));
  const bases = inv.map((s) => baseOf(s, rawById.get(s.id), input.stack));
  const toRead = new Set(brokenParts(bases).slice(0, settings.maxPartsRead).map((p) => p.id));
  if (toRead.size === 0) return null;

  const node = await resolveManagerNode(ctx).catch(() => null);
  const [parts, releases] = await Promise.all([
    Promise.all(
      inv.map((s, i) =>
        toRead.has(s.id) ? readPart(ctx, node?.id ?? null, s, bases[i]!, rawById.get(s.id)?.updatedAt ?? 0, settings) : bases[i]!,
      ),
    ),
    listReleases(ctx, { stackName: input.stack, limit: settings.releasesRead }).catch(() => []),
  ]);
  return diagnoseApp({ stack: input.stack, parts, releases, now: Date.now(), settings });
}
