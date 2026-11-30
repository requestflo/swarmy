/**
 * "Why is my app down?" — one cause in plain words and one fix the person
 * confirms in one step (BR-106 never stuck, BR-107 one step, BR-110 swarmy
 * prepares, the person confirms). Rule-based and PURE: the controller's
 * gatherer (`packages/trpc` `diagnosis.service.ts`) feeds it what Docker
 * already knows — the Swarm task's error, the last lines the part printed,
 * its health probes, its memory limit — plus the app's release history; the
 * demo feeds it seeded facts. No telemetry suite and no AI model is needed
 * (BR-111, DR-058). Composed on every read, never stored (DR-005).
 *
 * Every fix is carried out by an action swarmy already has (`services.update`,
 * `services.setSecretVar`, `services.restart`, `releases.rollback`), so its
 * policy check and audit row are the ones that action already writes (BR-007, DR-036).
 */
import {
  KILLED_EXIT_CODE,
  errorLine,
  errorSaysMemory,
  exitCodeOf,
  healthCommand,
  memoryLine,
  missingVariable,
  pullFailure,
} from './diagnosis-signals';
import type { InvServiceStatus } from './inventory';
import { releaseLabel } from './release-label';
import type { ReleaseView } from './views';

// ── settings (BR-100: every threshold is named, with a default) ─────────────

export interface DiagnosisSettings {
  /** A deploy this many minutes or less before the failures began is the suspect. */
  releaseSuspectMinutes: number;
  /** "Give it more memory" multiplies the current limit by this. */
  memoryRaiseFactor: number;
  /** Never suggest a memory limit above this, per copy (bytes). */
  memoryCeilingBytes: number;
  /** Lines of the failing part's output read and shown. */
  logTailLines: number;
  /** Failing parts read in detail per app (the rest are counted, not read). */
  maxPartsRead: number;
  /** How long the controller waits for a part's last lines (ms). */
  logReadTimeoutMs: number;
  /** A missing variable is read only from this many last lines (the ones just before it stopped). */
  missingVariableLines: number;
  /** How long the controller keeps a part's inspect and last lines for other viewers (ms). */
  readCacheMs: number;
}

export const DEFAULT_DIAGNOSIS_SETTINGS: Readonly<DiagnosisSettings> = {
  releaseSuspectMinutes: 30,
  memoryRaiseFactor: 2,
  memoryCeilingBytes: 16 * 1024 ** 3,
  logTailLines: 40,
  maxPartsRead: 3,
  logReadTimeoutMs: 4_000,
  missingVariableLines: 8,
  readCacheMs: 10_000,
};

// ── input: what the gatherer (or the demo) knows ────────────────────────────

export interface DiagnosisPart {
  /** Docker service id. */
  id: string;
  /** Docker service name (`storefront_web`). */
  name: string;
  /** The part's name inside the app (`web`). */
  short: string;
  status: InvServiceStatus;
  replicas: { desired: number; running: number };
  image: string;
  /** The Swarm task's last error (already through `explainImagePullError`). */
  lastError?: string;
  lastErrorAt?: number;
  /** When this run of failures began (the oldest failed task Swarm keeps); undefined from an older agent. */
  failingSince?: number;
  /** Failed tasks in the agent's recent window (10 min). */
  recentFailures?: number;
  /** Memory limit per copy: bytes, null = no limit, undefined = the spec wasn't read. */
  memoryLimitBytes?: number | null;
  /** CPU limit per copy (cores), carried unchanged by a memory fix. */
  cpuLimit?: number | null;
  /** Variable NAMES on the spec (plain and secret). Never values. Undefined = not read. */
  envKeys?: string[];
  /** The health check on the live spec (`["CMD", …]`); null = none or switched off; undefined = unread. */
  healthcheckTest?: string[] | null;
  /** Docker's health record for its newest copy with a check. */
  health?: {
    status: 'starting' | 'healthy' | 'unhealthy' | 'none';
    failingStreak: number;
    test: string[] | null;
    lastFailure: { exitCode: number; output?: string } | null;
  } | null;
  /** Its last printed lines (oldest first). Undefined = not read. */
  logTail?: string[];
}

export interface DiagnosisInput {
  stack: string;
  /** Every part of the app; healthy ones count for "the other parts are running". */
  parts: DiagnosisPart[];
  /** The app's releases, newest first. */
  releases: ReleaseView[];
  now: number;
  settings?: Partial<DiagnosisSettings>;
}

// ── output ───────────────────────────────────────────────────────────────────

export type DiagnosisRule =
  | 'image-pull'
  | 'missing-variable'
  | 'memory'
  | 'healthcheck'
  | 'crash'
  | 'release'
  | 'unknown';

/** Where an "open" fix goes: the registry login, the app's variables, the part's settings. */
export type DiagnosisPlace = 'registry' | 'variables' | 'part-settings';

export type DiagnosisFix =
  | { kind: 'memory'; serviceId: string; part: string; fromBytes: number; toBytes: number; cpus: number | null }
  | { kind: 'set-variable'; serviceId: string; serviceName: string; part: string; key: string }
  | { kind: 'rollback'; release: ReleaseView; label: string }
  | { kind: 'retry'; serviceId: string; part: string }
  | { kind: 'open'; place: DiagnosisPlace; serviceId: string; label: string };

export interface AppDiagnosis {
  stack: string;
  /** `down`: nothing that should run is running; `partly`: some of it is. */
  state: 'down' | 'partly';
  rule: DiagnosisRule;
  part: { id: string; name: string; short: string };
  /** The sentence headline: the cause. */
  headline: string;
  /** Why swarmy thinks so, in plain words. */
  cause: string;
  /** How much of the app is down — never "the rest is fine" when it isn't. */
  scope: string;
  /** What the fix does and why it is safe. */
  plan: string;
  /** The one fix (the page's coral button). */
  fix: DiagnosisFix;
  /** Quieter ways forward (put back, retry). */
  also: DiagnosisFix[];
  /** Controls-depth facts: exit code, limit, failures, the rule that matched. */
  evidence: string[];
  /** The line the cause was read from, if any. */
  quote: string | null;
  /** The part's last printed lines (empty when none were read). */
  logTail: string[];
}

// ── words ────────────────────────────────────────────────────────────────────

const MIB = 1024 ** 2;

/** "256 MB", "1 GB", "1.5 GB". */
export function memoryWords(bytes: number): string {
  const mib = bytes / MIB;
  return mib >= 1024 ? `${Math.round((mib / 1024) * 10) / 10} GB` : `${Math.round(mib)} MB`;
}

/** "12 minutes", "2 hours", "under a minute". */
function spanWords(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  const say = (n: number, u: string): string => `${n} ${u}${n === 1 ? '' : 's'}`;
  if (mins < 1) return 'under a minute';
  if (mins < 60) return say(mins, 'minute');
  const h = Math.round(mins / 60);
  return h < 24 ? say(h, 'hour') : say(Math.round(h / 24), 'day');
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const quoteWords = (s: string, max = 160): string => `“${s.length > max ? `${s.slice(0, max - 1)}…` : s.trim()}”`;

/** The memory to suggest: the limit × the factor, rounded up to 64 MiB, under the ceiling (null = no room). */
export function raisedMemory(limit: number, s: Pick<DiagnosisSettings, 'memoryRaiseFactor' | 'memoryCeilingBytes'>): number | null {
  const step = 64 * MIB;
  const next = Math.min(Math.ceil((limit * s.memoryRaiseFactor) / step) * step, s.memoryCeilingBytes);
  return next > limit ? next : null;
}

// ── which part, which release ────────────────────────────────────────────────

const isBroken = (p: Pick<DiagnosisPart, 'status'>): boolean => p.status === 'failing' || p.status === 'degraded';

/** The broken parts, worst first: nothing running before some running, then the newest error. */
export function brokenParts<P extends Pick<DiagnosisPart, 'status' | 'replicas' | 'lastErrorAt'>>(parts: P[]): P[] {
  return parts
    .filter(isBroken)
    .sort(
      (a, b) =>
        Number(a.replicas.running > 0) - Number(b.replicas.running > 0) || (b.lastErrorAt ?? 0) - (a.lastErrorAt ?? 0),
    );
}

interface Suspect {
  head: ReleaseView;
  /** The newest healthy release older than the one live when the failures began. */
  putBack: ReleaseView | null;
  /** The head went out in the window just before the failures began. */
  suspect: boolean;
  /** When the failures began (ms), as far as Swarm remembers. */
  since: number;
}

/**
 * Which deploy the failures follow, and what to put back (DR-059). `since` is
 * when this run of failures began (the oldest failed task Swarm keeps). The
 * release live at that moment is the one in question: a deploy made DURING
 * the failures is never the suspect, and the put-back is older than the
 * release live when they began, so it can't be one that was already failing.
 * Without `since` (an older agent) no deploy is the suspect; put back is only
 * offered beside the other ways forward.
 */
function releaseSuspect(releases: ReleaseView[], since: number | undefined, now: number, s: DiagnosisSettings): Suspect | null {
  const head = releases[0];
  if (!head) return null;
  const at = (r: ReleaseView): number => Date.parse(r.createdAt);
  const from = since ?? now;
  const liveIdx = releases.findIndex((r) => Number.isFinite(at(r)) && at(r) <= from);
  // Every release went out after the failures began: none of them is known to have worked.
  if (liveIdx < 0) return { head, putBack: null, suspect: false, since: from };
  const putBack = releases.slice(liveIdx + 1).find((r) => r.status === 'healthy' || r.status === 'superseded') ?? null;
  const suspect =
    since !== undefined && liveIdx === 0 && head.status !== 'rolled-back' && from - at(head) <= s.releaseSuspectMinutes * 60_000;
  return { head, putBack, suspect, since: from };
}

// ── the rules ────────────────────────────────────────────────────────────────

interface Finding {
  rule: DiagnosisRule;
  headline: string;
  cause: string;
  quote: string | null;
  /** The rule's own fix; null = the generic retry / put-back applies. */
  fix: DiagnosisFix | null;
  /** A deploy is the likelier cause, so put-back leads (when there is one). */
  rollbackLeads: boolean;
  evidence: string[];
}

function find(p: DiagnosisPart, rel: Suspect | null, s: DiagnosisSettings): Finding {
  const lines = p.logTail ?? [];
  const err = p.lastError;
  const exit = exitCodeOf(err);
  const suspect = !!rel?.suspect;
  const base = [
    err ? `task error: ${err}` : 'no task error reported',
    ...(p.recentFailures ? [`${plural(p.recentFailures, 'failed start')} in 10 min`] : []),
  ];

  const pull = pullFailure(err);
  if (pull) {
    return pull === 'rate-limit'
      ? {
          rule: 'image-pull',
          headline: `${p.short} can’t download its image.`,
          cause: 'Docker Hub is refusing the download: it caps downloads from servers that aren’t signed in. A Docker Hub login fixes it for every app.',
          quote: err ?? null,
          fix: { kind: 'open', place: 'registry', serviceId: p.id, label: 'Add a Docker Hub login' },
          rollbackLeads: false,
          evidence: [...base, `rule: image-pull (rate limit) · ${p.image}`],
        }
      : {
          rule: 'image-pull',
          headline: `${p.short} can’t download its image.`,
          cause: `The server can’t fetch ${p.image}: the image or its tag doesn’t exist, or swarmy has no login for its registry.`,
          quote: err ?? null,
          fix: rel?.putBack ? null : { kind: 'open', place: 'part-settings', serviceId: p.id, label: 'Change the image' },
          rollbackLeads: true,
          evidence: [...base, `rule: image-pull · ${p.image}`],
        };
  }

  // Memory first: a part killed for memory often prints warnings about other things on the way down.
  const memLine = memoryLine(lines);
  const strongMemory = !!memLine || errorSaysMemory(err);
  const health = p.health;
  const healthFailing =
    (!!health && health.status === 'unhealthy') || (!!err && /unhealthy/i.test(err));
  // The check from the running copy, else from the live spec (nothing running has no probes).
  const cmd = healthCommand(health?.test ?? p.healthcheckTest ?? null);
  // A plain exit 137 on a part with a health check is more often the check than memory.
  const killed = exit === KILLED_EXIT_CODE;
  if (strongMemory || (killed && !healthFailing && !cmd)) {
    return memoryFinding(p, memLine, exit, base, s);
  }

  // Only the last few lines, the ones just before it stopped (warnings are skipped by the reader).
  const missing = missingVariable(lines.slice(-s.missingVariableLines), p.envKeys ?? []);
  if (missing) return missingFinding(p, missing, base);

  if (!healthFailing && killed && cmd) {
    return {
      rule: 'healthcheck',
      headline: `${p.short} keeps being stopped, most likely by its health check.`,
      cause: `Docker stopped it (exit 137). Its health check runs ${quoteWords(cmd, 120)}, and Swarm stops a copy whose check keeps failing. Nothing it printed mentions memory.${suspect ? ' It began after the last deploy.' : ''}`,
      quote: null,
      fix: null,
      rollbackLeads: suspect,
      evidence: [...base, `rule: healthcheck (exit 137, check on the spec) · ${cmd}`],
    };
  }

  if (healthFailing) {
    const got = health?.lastFailure;
    const gotWords = got ? `got exit ${got.exitCode}${got.output ? `: ${quoteWords(got.output, 120)}` : ''}` : 'keeps failing';
    return {
      rule: 'healthcheck',
      headline: `${p.short}’s health check keeps failing.`,
      cause: `${cmd ? `The check runs ${quoteWords(cmd, 120)} and ${gotWords}` : `Its health check ${gotWords}`}, so Swarm keeps replacing it.${suspect ? ' It began after the last deploy.' : ''}`,
      quote: got?.output ?? null,
      fix: null,
      rollbackLeads: suspect,
      evidence: [
        ...base,
        `rule: healthcheck${health ? ` · ${health.failingStreak} failed in a row` : ''}${cmd ? ` · ${cmd}` : ''}`,
      ],
    };
  }

  if (exit !== null && exit !== 0) {
    const said = errorLine(lines);
    return {
      rule: 'crash',
      headline: `${p.short} keeps stopping with exit code ${exit}.`,
      cause: `${said ? `The last error it printed: ${quoteWords(said)}.` : 'It printed nothing that says why.'}${suspect ? ' It began after the last deploy.' : ''}`,
      quote: said,
      fix: null,
      rollbackLeads: suspect,
      evidence: [...base, `rule: crash · exit ${exit}`],
    };
  }

  if (suspect && rel) {
    return {
      rule: 'release',
      headline: `${p.short} started failing right after the last deploy.`,
      cause: `${releaseLabel(rel.head)} went out ${spanWords(rel.since - Date.parse(rel.head.createdAt))} before it began failing${rel.putBack ? `, and ${releaseLabel(rel.putBack)} ran fine before it` : ''}.`,
      quote: errorLine(lines),
      fix: null,
      rollbackLeads: true,
      evidence: [...base, `rule: release · ${rel.head.id}`],
    };
  }

  return {
    rule: 'unknown',
    headline: `${p.short} won’t stay up, and swarmy can’t see why yet.`,
    cause: `${err ? `Docker says ${quoteWords(err)}.` : 'Docker gives no reason.'} ${lines.length ? 'Here is what it printed last.' : 'It printed nothing swarmy could read.'}`,
    quote: errorLine(lines),
    fix: null,
    rollbackLeads: false,
    evidence: [...base, 'rule: unknown'],
  };
}

function memoryFinding(p: DiagnosisPart, memLine: string | null, exit: number | null, base: string[], s: DiagnosisSettings): Finding {
  const limit = p.memoryLimitBytes;
  const how = memLine ? `It printed ${quoteWords(memLine)}` : `Docker stopped it${exit === KILLED_EXIT_CODE ? ' (exit 137)' : ''}`;
  const times = p.recentFailures && p.recentFailures > 1 ? `, ${plural(p.recentFailures, 'time')} in 10 minutes` : '';
  const evidence = [...base, `rule: memory · limit ${typeof limit === 'number' ? memoryWords(limit) : limit === null ? 'none' : 'unread'}`];
  if (typeof limit === 'number' && limit > 0) {
    const to = raisedMemory(limit, s);
    return {
      rule: 'memory',
      headline: `${p.short} keeps running out of memory.`,
      cause: to
        ? `${how}${times}: it needs more than its ${memoryWords(limit)} limit.`
        : `${how}${times}, and it already has ${memoryWords(limit)}, the most swarmy suggests. It may be leaking memory.`,
      quote: memLine,
      fix: to ? { kind: 'memory', serviceId: p.id, part: p.short, fromBytes: limit, toBytes: to, cpus: p.cpuLimit ?? null } : null,
      rollbackLeads: !to,
      evidence,
    };
  }
  if (limit === undefined) {
    return {
      rule: 'memory',
      headline: `${p.short} keeps running out of memory.`,
      cause: `${how}${times}. swarmy couldn’t read its memory limit just now, so it can’t say how much more to give it.`,
      quote: memLine,
      fix: { kind: 'open', place: 'part-settings', serviceId: p.id, label: 'Check its memory' },
      rollbackLeads: false,
      evidence,
    };
  }
  return {
    rule: 'memory',
    headline: `${p.short} keeps running out of memory.`,
    cause: `${how}${times}. It has no memory limit of its own, so the server it runs on ran short.`,
    quote: memLine,
    fix: null,
    rollbackLeads: false,
    evidence,
  };
}

function missingFinding(p: DiagnosisPart, missing: { key: string; line: string }, base: string[]): Finding {
  const { key, line } = missing;
  const said = `It printed ${quoteWords(line)} and stopped.`;
  const check: DiagnosisFix = { kind: 'open', place: 'variables', serviceId: p.id, label: `Check ${key}` };
  if (p.envKeys === undefined) {
    return {
      rule: 'missing-variable',
      headline: `${p.short} says ${key} is missing.`,
      cause: `${said} swarmy couldn’t read its variables just now, so it can’t tell whether ${key} is set.`,
      quote: line,
      fix: check,
      rollbackLeads: false,
      evidence: [...base, `rule: missing-variable · ${key} · variables unread`],
    };
  }
  const isSet = p.envKeys.includes(key);
  return {
    rule: 'missing-variable',
    headline: isSet ? `${p.short} says ${key} is missing.` : `${p.short} stops because ${key} isn’t set.`,
    cause: isSet ? `${said} ${key} is set, so its value may be empty or wrong.` : `${said} ${key} isn’t one of its variables yet.`,
    quote: line,
    fix: isSet ? check : { kind: 'set-variable', serviceId: p.id, serviceName: p.name, part: p.short, key },
    rollbackLeads: false,
    evidence: [...base, `rule: missing-variable · ${key} ${isSet ? 'is on the spec' : 'is not on the spec'}`],
  };
}

// ── words around the fix ─────────────────────────────────────────────────────

function scopeWords(stack: string, main: DiagnosisPart, parts: DiagnosisPart[]): { state: 'down' | 'partly'; scope: string } {
  const wanted = parts.filter((p) => p.replicas.desired > 0);
  const down = wanted.every((p) => p.replicas.running === 0);
  if (down) {
    return { state: 'down', scope: wanted.length <= 1 ? `${stack} is down.` : `${stack} is down: none of its ${wanted.length} parts is running.` };
  }
  const others = wanted.filter((p) => p.id !== main.id);
  const otherBroken = others.filter(isBroken).length;
  const copies = main.replicas.running > 0 ? `${main.short} is running ${main.replicas.running} of ${main.replicas.desired} copies. ` : '';
  const rest =
    others.length === 0
      ? ''
      : otherBroken === 0
        ? others.length === 1
          ? 'The other part is running.'
          : `The other ${others.length} parts are running.`
        : `${plural(otherBroken, 'other part')} ${otherBroken === 1 ? 'is' : 'are'} down too.`;
  return { state: 'partly', scope: `${copies}${rest}`.trim() };
}

export function planWords(fix: DiagnosisFix): string {
  switch (fix.kind) {
    case 'memory':
      return `Give ${fix.part} ${memoryWords(fix.toBytes)} instead of ${memoryWords(fix.fromBytes)}. It restarts one copy at a time; your data isn’t touched.`;
    case 'set-variable':
      return `Type its value and ${fix.part} restarts with it, one copy at a time.`;
    case 'rollback':
      return `Put back ${fix.label}, which ran fine before. One copy at a time; your data isn’t touched.`;
    case 'retry':
      return `Start ${fix.part} again. Nothing about it changes.`;
    case 'open':
      return fix.place === 'registry'
        ? 'Sign in once and every app’s downloads use it.'
        : fix.place === 'variables'
          ? 'Its variables and secrets open; check the value there.'
          : 'Its settings open over the app.';
  }
}

/** The fix's button words. */
export function fixLabel(fix: DiagnosisFix): string {
  switch (fix.kind) {
    case 'memory':
      return `Give it ${memoryWords(fix.toBytes)}`;
    case 'set-variable':
      return `Set ${fix.key}`;
    case 'rollback':
      return `Put back ${fix.label}`;
    case 'retry':
      return 'Retry';
    case 'open':
      return fix.label;
  }
}

/**
 * The app's diagnosis, or null when nothing in it is failing or degraded.
 * One cause (the worst part's), one fix, and the quieter ways forward.
 */
export function diagnoseApp(input: DiagnosisInput): AppDiagnosis | null {
  const s: DiagnosisSettings = { ...DEFAULT_DIAGNOSIS_SETTINGS, ...input.settings };
  const main = brokenParts(input.parts)[0];
  if (!main) return null;
  const rel = releaseSuspect(input.releases, main.failingSince, input.now, s);
  const f = find(main, rel, s);

  const retry: DiagnosisFix = { kind: 'retry', serviceId: main.id, part: main.short };
  const rollback: DiagnosisFix | null = rel?.putBack
    ? { kind: 'rollback', release: rel.putBack, label: releaseLabel(rel.putBack) }
    : null;
  const lead: DiagnosisFix = f.fix ?? (f.rollbackLeads && rollback ? rollback : retry);
  const also = ([rollback, retry] as (DiagnosisFix | null)[]).filter((x): x is DiagnosisFix => !!x && x.kind !== lead.kind);
  // Put back is offered beside a rule's own fix only when a deploy is the suspect.
  const offered = also.filter((x) => x.kind !== 'rollback' || !f.fix || !!rel?.suspect);

  const { state, scope } = scopeWords(input.stack, main, input.parts);
  const releaseLine = rel
    ? [`last deploy ${rel.head.id} (${rel.head.status}) ${spanWords(input.now - Date.parse(rel.head.createdAt))} ago${rel.suspect ? ' · suspect' : ''}`]
    : [];
  return {
    stack: input.stack,
    state,
    rule: f.rule,
    part: { id: main.id, name: main.name, short: main.short },
    headline: f.headline,
    cause: f.cause,
    scope,
    plan: planWords(lead),
    fix: lead,
    also: offered,
    evidence: [...f.evidence, ...releaseLine],
    quote: f.quote,
    logTail: main.logTail ?? [],
  };
}
