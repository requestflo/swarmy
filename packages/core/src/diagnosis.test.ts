import { describe, expect, it } from 'bun:test';
import { DEFAULT_DIAGNOSIS_SETTINGS, diagnoseApp, fixLabel, raisedMemory, type DiagnosisPart } from './diagnosis';
import { explainImagePullError } from './pull-errors';
import type { ReleaseView } from './views';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const MB = 1024 ** 2;
const min = (n: number): number => n * 60_000;

const part = (short: string, extra: Partial<DiagnosisPart> = {}): DiagnosisPart => ({
  id: `svc-${short}`,
  name: `shop_${short}`,
  short,
  status: 'running',
  replicas: { desired: 1, running: 1 },
  image: `ghcr.io/acme/${short}:2.0.0`,
  ...extra,
});

const down = (short: string, extra: Partial<DiagnosisPart> = {}): DiagnosisPart =>
  part(short, { status: 'failing', replicas: { desired: 1, running: 0 }, lastErrorAt: NOW - min(1), failingSince: NOW - min(4), recentFailures: 4, ...extra });

const release = (id: string, tag: string, status: ReleaseView['status'], agoMin: number): ReleaseView => ({
  id,
  stackName: 'shop',
  status,
  images: [{ name: 'web', image: `ghcr.io/acme/web:${tag}` }],
  actor: 'ana@acme.dev',
  strategy: null,
  healthGate: null,
  notes: null,
  createdAt: new Date(NOW - min(agoMin)).toISOString(),
});

/** An app whose last deploy (v2.0.0) went out 5 minutes ago; v1.9.0 ran fine. */
const RECENT = [release('r2', '2.0.0', 'failed', 5), release('r1', '1.9.0', 'superseded', 600)];
/** The last deploy was days ago: no deploy is the suspect. */
const OLD = [release('r2', '2.0.0', 'healthy', 4_000), release('r1', '1.9.0', 'superseded', 9_000)];

const run = (parts: DiagnosisPart[], releases: ReleaseView[] = OLD) => diagnoseApp({ stack: 'shop', parts, releases, now: NOW });

describe('diagnoseApp — nothing to say when nothing is down (BR-106)', () => {
  it('returns null for a healthy, deploying or idle app', () => {
    expect(run([part('web'), part('api', { status: 'deploying' }), part('cron', { status: 'idle', replicas: { desired: 0, running: 0 } })])).toBeNull();
  });
});

describe('diagnoseApp — killed for memory → raise its memory limit (BR-110)', () => {
  it('doubles the limit, carries the CPU limit, and says the rest is running', () => {
    const d = run([down('web', { lastError: 'task: non-zero exit (137)', memoryLimitBytes: 256 * MB, cpuLimit: 0.5 }), part('api'), part('db')])!;
    expect(d.rule).toBe('memory');
    expect(d.headline).toBe('web keeps running out of memory.');
    expect(d.cause).toBe('Docker stopped it (exit 137), 4 times in 10 minutes: it needs more than its 256 MB limit.');
    expect(d.fix).toEqual({ kind: 'memory', serviceId: 'svc-web', part: 'web', fromBytes: 256 * MB, toBytes: 512 * MB, cpus: 0.5 });
    expect(fixLabel(d.fix)).toBe('Give it 512 MB');
    expect(d.plan).toBe('Give web 512 MB instead of 256 MB. It restarts one copy at a time; your data isn’t touched.');
    expect(d.state).toBe('partly');
    expect(d.scope).toBe('The other 2 parts are running.');
    expect(d.also.map((f) => f.kind)).toEqual(['retry']);
  });

  it('reads a heap-out-of-memory line even without exit 137', () => {
    const d = run([down('web', { lastError: 'task: non-zero exit (134)', memoryLimitBytes: 512 * MB, logTail: ['FATAL ERROR: JavaScript heap out of memory'] })])!;
    expect(d.rule).toBe('memory');
    expect(d.quote).toBe('FATAL ERROR: JavaScript heap out of memory');
    expect(d.fix.kind).toBe('memory');
  });

  it('with no limit of its own, blames the server and retries', () => {
    const d = run([down('web', { lastError: 'task: non-zero exit (137)', memoryLimitBytes: null })])!;
    expect(d.cause).toBe('Docker stopped it (exit 137), 4 times in 10 minutes. It has no memory limit of its own, so the server it runs on ran short.');
    expect(d.fix.kind).toBe('retry');
  });

  it('never suggests more than the ceiling (a named default, BR-100)', () => {
    expect(raisedMemory(256 * MB, DEFAULT_DIAGNOSIS_SETTINGS)).toBe(512 * MB);
    expect(raisedMemory(300 * MB, DEFAULT_DIAGNOSIS_SETTINGS)).toBe(640 * MB);
    expect(raisedMemory(16 * 1024 * MB, DEFAULT_DIAGNOSIS_SETTINGS)).toBeNull();
    expect(raisedMemory(1024 * MB, { memoryRaiseFactor: 1.5, memoryCeilingBytes: 1024 * MB })).toBeNull();
  });
});

describe('diagnoseApp — a missing variable → set that variable', () => {
  const tail = ['> node server.js', 'Error: Missing required environment variable: DATABASE_URL'];

  it('offers to set it when it isn’t on the part', () => {
    const d = run([down('api', { lastError: 'task: non-zero exit (1)', envKeys: ['PORT'], logTail: tail })])!;
    expect(d.rule).toBe('missing-variable');
    expect(d.headline).toBe('api stops because DATABASE_URL isn’t set.');
    expect(d.fix).toEqual({ kind: 'set-variable', serviceId: 'svc-api', serviceName: 'shop_api', part: 'api', key: 'DATABASE_URL' });
    expect(fixLabel(d.fix)).toBe('Set DATABASE_URL');
    expect(d.state).toBe('down');
    expect(d.scope).toBe('shop is down.');
  });

  it('points at the variables when it is set but the app still says missing', () => {
    const d = run([down('api', { envKeys: ['DATABASE_URL'], logTail: tail })])!;
    expect(d.headline).toBe('api says DATABASE_URL is missing.');
    expect(d.fix).toEqual({ kind: 'open', place: 'variables', serviceId: 'svc-api', label: 'Check DATABASE_URL' });
  });
});

describe('diagnoseApp — failing right after a release → put the previous one back', () => {
  it('leads with the put-back when nothing more specific is known', () => {
    const d = run([down('web', { lastErrorAt: NOW - min(1) })], RECENT)!;
    expect(d.rule).toBe('release');
    expect(d.headline).toBe('web started failing right after v2.0.0 went out.');
    expect(d.cause).toBe('v2.0.0 went out 1 minute before it began failing, and v1.9.0 ran fine before it.');
    expect(d.fix.kind).toBe('rollback');
    expect(fixLabel(d.fix)).toBe('Put back v1.9.0');
    expect(d.also.map((f) => f.kind)).toEqual(['retry']);
  });

  it('leads with the put-back for a crash that began after the deploy', () => {
    const d = run([down('web', { lastError: 'task: non-zero exit (1)', logTail: ['TypeError: cannot read properties of undefined'] })], RECENT)!;
    expect(d.rule).toBe('crash');
    expect(d.cause).toBe('The last error it printed: “TypeError: cannot read properties of undefined”. It began after v2.0.0 went out.');
    expect(d.fix.kind).toBe('rollback');
  });

  it('keeps a rule’s own fix first, with the put-back beside it', () => {
    const d = run([down('web', { lastError: 'task: non-zero exit (137)', memoryLimitBytes: 256 * MB })], RECENT)!;
    expect(d.fix.kind).toBe('memory');
    expect(d.also.map((f) => f.kind)).toEqual(['rollback', 'retry']);
  });
});

describe('diagnoseApp — an image that can’t be pulled → the pull error explained', () => {
  it('sends a Docker Hub rate limit to the registry login', () => {
    const limited = explainImagePullError('toomanyrequests: You have reached your pull rate limit');
    const d = run([down('web', { image: 'acme/web:2.0.0', lastError: limited })])!;
    expect(d.rule).toBe('image-pull');
    expect(d.fix).toEqual({ kind: 'open', place: 'registry', serviceId: 'svc-web', label: 'Add a Docker Hub login' });
  });

  it('a registry or cache error from another registry says retry, not a Hub login', () => {
    const err = explainImagePullError('received unexpected HTTP status: 503 Service Unavailable');
    const d = run([down('web', { lastError: err })])!; // ghcr.io/acme/web:2.0.0
    expect(d.headline).toBe('web can’t download its image right now.');
    expect(d.cause).toBe('The registry for ghcr.io/acme/web:2.0.0 answered with an error. It usually passes, so try again.');
    expect(d.fix.kind).toBe('retry');
    const hubLimitOnGhcr = run([down('web', { lastError: explainImagePullError('toomanyrequests: slow down') })])!;
    expect(hubLimitOnGhcr.fix.kind).toBe('retry');
  });

  it('puts back the image that worked when the new one doesn’t exist', () => {
    const d = run([down('web', { lastError: 'No such image: ghcr.io/acme/web:2.0.0' })], RECENT)!;
    expect(d.cause).toBe('The server can’t fetch ghcr.io/acme/web:2.0.0: the image or its tag doesn’t exist, or swarmy has no login for its registry.');
    expect(d.fix.kind).toBe('rollback');
  });

  it('with nothing to put back, opens the part to change its image', () => {
    const d = run([down('web', { lastError: 'No such image: ghcr.io/acme/web:2.0.0' })], [])!;
    expect(d.fix).toEqual({ kind: 'open', place: 'part-settings', serviceId: 'svc-web', label: 'Change the image' });
  });
});

describe('diagnoseApp — a failing health check → what it runs and what it got', () => {
  it('quotes the check and its answer', () => {
    const d = run([
      down('web', {
        lastError: 'task: non-zero exit (137)',
        health: {
          status: 'unhealthy',
          failingStreak: 3,
          test: ['CMD', 'wget', '-qO-', 'http://localhost:3000/health'],
          lastFailure: { exitCode: 1, output: 'wget: server returned error: HTTP/1.1 503' },
        },
      }),
    ])!;
    expect(d.rule).toBe('healthcheck');
    expect(d.cause).toBe('The check runs “wget -qO- http://localhost:3000/health” and got exit 1: “wget: server returned error: HTTP/1.1 503”, so Swarm keeps replacing it.');
    expect(d.fix.kind).toBe('retry');
  });
});

describe('diagnoseApp — unknown → the log tail with Retry and Put back', () => {
  it('says it can’t see why, shows the tail, and offers both ways forward', () => {
    const d = run([down('web', { lastErrorAt: undefined, logTail: ['booting', 'ready'] }), down('api', { lastErrorAt: undefined })])!;
    expect(d.rule).toBe('unknown');
    expect(d.headline).toBe('web won’t stay up, and swarmy can’t see why yet.');
    expect(d.cause).toBe('Docker gives no reason. Here is what it printed last.');
    expect(d.logTail).toEqual(['booting', 'ready']);
    expect(d.fix.kind).toBe('retry');
    expect(d.also.map((f) => f.kind)).toEqual(['rollback']);
    expect(d.state).toBe('down');
    expect(d.scope).toBe('shop is down: none of its 2 parts is running.');
  });

  it('never says the rest is fine when another part is down too', () => {
    const d = run([down('web'), part('api', { status: 'degraded', replicas: { desired: 2, running: 1 } }), part('db')])!;
    expect(d.part.short).toBe('web');
    expect(d.scope).toBe('1 other part is down too.');
  });

  it('counts copies when the worst part is only partly up', () => {
    const d = run([part('web', { status: 'degraded', replicas: { desired: 3, running: 1 } }), part('api')])!;
    expect(d.scope).toBe('web is running 1 of 3 copies. The other part is running.');
  });
});

describe('diagnoseApp — review fixes (DR-059)', () => {
  it('memory beats a warning about an optional variable', () => {
    const d = run([
      down('web', {
        lastError: 'task: non-zero exit (137)',
        memoryLimitBytes: 256 * MB,
        logTail: ['SENTRY_DSN is not set, error reporting disabled', 'listening on :3000'],
      }),
    ])!;
    expect(d.rule).toBe('memory');
  });

  it('reads a missing variable only from the last lines before it stopped', () => {
    const early = ['DATABASE_URL is not set', ...Array.from({ length: 10 }, (_, i) => `GET /health 200 ${i}ms`)];
    const d = run([down('api', { lastError: 'task: non-zero exit (1)', envKeys: [], logTail: early })])!;
    expect(d.rule).toBe('crash');
  });

  it('a deploy made during a crash loop is not the suspect, and put back skips it', () => {
    const during = [release('r3', '2.1.0', 'failed', 5), release('r2', '2.0.0', 'healthy', 600), release('r1', '1.9.0', 'superseded', 900)];
    const d = run([down('web', { lastError: 'task: non-zero exit (1)', failingSince: NOW - min(60) })], during)!;
    expect(d.rule).toBe('crash');
    expect(d.fix.kind).toBe('retry');
    const back = d.also.find((f) => f.kind === 'rollback');
    expect(back?.kind === 'rollback' ? back.release.id : null).toBe('r1');
  });

  it('with no failure start (an older agent), no deploy is the suspect', () => {
    const d = run([down('web', { failingSince: undefined })], RECENT)!;
    expect(d.rule).toBe('unknown');
    expect(d.fix.kind).toBe('retry');
  });

  it('never offers to put back a release made after the failures began', () => {
    const d = run([down('web', { failingSince: NOW - min(700) })], RECENT)!;
    expect(d.also.some((f) => f.kind === 'rollback')).toBe(false);
  });

  it('says so when the memory limit couldn’t be read', () => {
    const d = run([down('web', { lastError: 'task: non-zero exit (137)' })])!;
    expect(d.cause).toBe('Docker stopped it (exit 137), 4 times in 10 minutes. swarmy couldn’t read its memory limit just now, so it can’t say how much more to give it.');
    expect(d.fix).toEqual({ kind: 'open', place: 'part-settings', serviceId: 'svc-web', label: 'Check its memory' });
  });

  it('says so when the variables couldn’t be read', () => {
    const d = run([down('api', { logTail: ['Error: Missing required environment variable: DATABASE_URL'] })])!;
    expect(d.headline).toBe('api says DATABASE_URL is missing.');
    expect(d.cause).toBe('It printed “Error: Missing required environment variable: DATABASE_URL” and stopped. swarmy couldn’t read its variables just now, so it can’t tell whether DATABASE_URL is set.');
    expect(d.fix).toEqual({ kind: 'open', place: 'variables', serviceId: 'svc-api', label: 'Check DATABASE_URL' });
  });
});

describe('diagnoseApp — exit 137 on a part with a health check (DR-059)', () => {
  const check = ['CMD', 'curl', '-f', 'http://localhost:3000/health'];

  it('a plain exit 137 is still memory: having a check doesn’t mean the check failed', () => {
    const d = run([down('web', { lastError: 'task: non-zero exit (137)', memoryLimitBytes: 256 * MB, healthcheckTest: check })])!;
    expect(d.rule).toBe('memory');
    expect(d.fix.kind).toBe('memory');
  });

  it('Swarm’s own health kill (“unhealthy container”) is the check, with what it runs from the spec', () => {
    const d = run([down('web', { lastError: 'unhealthy container', memoryLimitBytes: 256 * MB, healthcheckTest: check })])!;
    expect(d.rule).toBe('healthcheck');
    expect(d.cause).toBe('The check runs “curl -f http://localhost:3000/health” and keeps failing, so Swarm keeps replacing it.');
  });

  it('failing probes on a copy are the check, even with exit 137', () => {
    const health = { status: 'starting' as const, failingStreak: 2, test: check, lastFailure: { exitCode: 7 } };
    const d = run([down('web', { lastError: 'task: non-zero exit (137)', memoryLimitBytes: 256 * MB, health })])!;
    expect(d.rule).toBe('healthcheck');
  });

  it('an old out-of-memory line above the last lines doesn’t beat the current cause', () => {
    const tail = ['FATAL ERROR: JavaScript heap out of memory', ...Array.from({ length: 10 }, (_, i) => `GET / 200 ${i}ms`)];
    const d = run([down('web', { lastError: 'task: non-zero exit (1)', memoryLimitBytes: 256 * MB, logTail: tail })])!;
    expect(d.rule).toBe('crash');
  });

  it('still says memory when the logs do', () => {
    const d = run([
      down('web', { lastError: 'task: non-zero exit (137)', memoryLimitBytes: 256 * MB, healthcheckTest: check, logTail: ['FATAL ERROR: JavaScript heap out of memory'] }),
    ])!;
    expect(d.rule).toBe('memory');
  });
});

describe('diagnoseApp — the deploy live when the failures began stays the suspect (DR-059)', () => {
  it('r2 at 12:00, failures from 12:05, r3 at 12:10 still failing: blame r2, put back the one before', () => {
    // In minutes before NOW: r2 went out at 60, the failures began at 55, r3 went out at 50 and fails too.
    const rel = [release('r3', '2.1.0', 'failed', 50), release('r2', '2.0.0', 'superseded', 60), release('r1', '1.9.0', 'healthy', 600)];
    const d = run([down('web', { lastError: 'task: non-zero exit (1)', failingSince: NOW - min(55) })], rel)!;
    expect(d.rule).toBe('crash');
    expect(d.cause).toBe('It printed nothing that says why. It began after v2.0.0 went out.');
    expect(d.fix.kind).toBe('rollback');
    expect(d.fix.kind === 'rollback' ? [d.fix.release.id, d.fix.label] : null).toEqual(['r1', 'v1.9.0']);
    expect(d.evidence).toContain('suspect r2');
  });

  it('with no error, the release rule names the live release, not the newest', () => {
    const rel = [release('r3', '2.1.0', 'failed', 50), release('r2', '2.0.0', 'superseded', 60), release('r1', '1.9.0', 'healthy', 600)];
    const d = run([down('web', { failingSince: NOW - min(55) })], rel)!;
    expect(d.headline).toBe('web started failing right after v2.0.0 went out.');
    expect(d.cause).toBe('v2.0.0 went out 5 minutes before it began failing, and v1.9.0 ran fine before it.');
  });
});
