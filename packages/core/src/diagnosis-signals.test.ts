import { describe, expect, it } from 'bun:test';
import {
  errorLine,
  exitCodeOf,
  healthCommand,
  memoryLine,
  missingVariable,
  isDockerHubImage,
  pullFailure,
  tailLines,
} from './diagnosis-signals';

describe('third review: which registry an image comes from (DR-059)', () => {
  it('knows a Docker Hub image', () => {
    expect(isDockerHubImage('nginx:1.27')).toBe(true);
    expect(isDockerHubImage('acme/web:2')).toBe(true);
    expect(isDockerHubImage('docker.io/acme/web:2')).toBe(true);
    expect(isDockerHubImage('ghcr.io/acme/web:2')).toBe(false);
    expect(isDockerHubImage('localhost:5000/web:2')).toBe(false);
  });

  it('a Hub rate limit only on a Hub image; any other registry or cache 5xx is a registry error', () => {
    const limit = explainImagePullError('toomanyrequests: You have reached your pull rate limit');
    expect(pullFailure(limit, 'nginx:1.27')).toBe('rate-limit');
    expect(pullFailure(limit, 'ghcr.io/acme/web:2')).toBe('registry-error');
    expect(pullFailure(explainImagePullError('received unexpected HTTP status: 503 Service Unavailable'), 'nginx:1')).toBe('registry-error');
  });
});
import { explainImagePullError } from './pull-errors';

describe('exitCodeOf — the exit code in a task error (BR-106)', () => {
  it('reads Swarm’s and swarmy’s forms', () => {
    expect(exitCodeOf('task: non-zero exit (137)')).toBe(137);
    expect(exitCodeOf('exit code 1')).toBe(1);
    expect(exitCodeOf('No such image: web:9')).toBeNull();
    expect(exitCodeOf(undefined)).toBeNull();
  });
});

describe('missingVariable — how apps say a variable is missing', () => {
  const cases: [string, string][] = [
    ['Error: Missing required environment variable: DATABASE_URL', 'DATABASE_URL'],
    ['missing env var STRIPE_KEY', 'STRIPE_KEY'],
    ['environment variable "REDIS_URL" is not set', 'REDIS_URL'],
    ['FATAL: SECRET_KEY_BASE must be set', 'SECRET_KEY_BASE'],
    ['KeyError: \'DATABASE_URL\'', 'DATABASE_URL'],
    ['key not found: "SECRET_KEY_BASE" (KeyError)', 'SECRET_KEY_BASE'],
    ['required key API_TOKEN missing value', 'API_TOKEN'],
    ['❌ Invalid environment variables: { DATABASE_URL: Required }', 'DATABASE_URL'],
  ];
  for (const [line, key] of cases) {
    it(`finds ${key} in “${line}”`, () => {
      expect(missingVariable(['starting…', line])).toEqual({ key, line });
    });
  }

  it('never reads a lower-case word as a variable', () => {
    expect(missingVariable(['the database is not set up yet', 'missing config file at /etc/app.yml'])).toBeNull();
  });

  it('skips lines that only warn (the app carries on without it)', () => {
    expect(missingVariable(['SENTRY_DSN is not set, error reporting disabled', 'WARN: REDIS_URL is not set, using the in-memory cache'])).toBeNull();
  });

  it('takes the most recent mention', () => {
    expect(missingVariable(['FOO_BAR is not set', 'BAZ_QUX is not set'])?.key).toBe('BAZ_QUX');
  });
});

describe('memoryLine and pullFailure', () => {
  it('spots the usual out-of-memory lines', () => {
    expect(memoryLine(['ok', 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory'])).toContain('heap out of memory');
    expect(memoryLine(['Exception in thread "main" java.lang.OutOfMemoryError: Java heap space'])).toContain('OutOfMemoryError');
    expect(memoryLine(['GET / 200'])).toBeNull();
  });

  it('tells a rate limit from a missing image', () => {
    expect(pullFailure(explainImagePullError('toomanyrequests: You have reached your pull rate limit'))).toBe('rate-limit');
    expect(pullFailure('No such image: ghcr.io/northwind/web:9.9.9')).toBe('missing');
    expect(pullFailure('task: non-zero exit (1)')).toBeNull();
  });
});

describe('tailLines, errorLine and healthCommand', () => {
  it('splits chunks, strips colour and keeps the last lines', () => {
    expect(tailLines(['a\nb\n', '\x1b[31mc\x1b[0m\n\n', 'd'], 3)).toEqual(['b', 'c', 'd']);
    expect(tailLines(['a', 'b'], 0)).toEqual([]);
  });

  it('finds the last line that reads like an error', () => {
    expect(errorLine(['Error: connect ECONNREFUSED 10.0.0.5:5432', 'retrying', 'listening on :3000'])).toBe('Error: connect ECONNREFUSED 10.0.0.5:5432');
    expect(errorLine(['listening on :3000'])).toBeNull();
  });

  it('shows a health check as a person would type it', () => {
    expect(healthCommand(['CMD', 'wget', '-qO-', 'http://localhost:3000/health'])).toBe('wget -qO- http://localhost:3000/health');
    expect(healthCommand(['CMD-SHELL', 'curl -f http://localhost/ || exit 1'])).toBe('curl -f http://localhost/ || exit 1');
    expect(healthCommand(['NONE'])).toBeNull();
    expect(healthCommand(null)).toBeNull();
  });
});

describe('second review: pull, warnings and acronyms (DR-059)', () => {
  it('a container that fails to start is not a missing image', () => {
    const err = 'starting container failed: OCI runtime create failed: exec: "./entrypoint.sh": permission denied: unknown';
    expect(pullFailure(err)).toBeNull();
    expect(pullFailure('pull access denied for acme/web, repository does not exist or may require docker login')).toBe('missing');
    expect(pullFailure('Error response from daemon: denied: requested access to the resource is denied')).toBe('missing');
  });

  it('a line counts as a warning only by its level prefix, or by carry-on words after the name', () => {
    const real = 'Error: DATABASE_URL is required. Set DEBUG=1 for more info';
    expect(missingVariable([real])).toEqual({ key: 'DATABASE_URL', line: real });
    expect(missingVariable(['2026-11-30T12:00:00Z WARN DATABASE_URL is not set'])).toBeNull();
    expect(missingVariable(['time=12:00 level=warn msg="REDIS_URL is not set"'])).toBeNull();
    expect(missingVariable(['[info] SMTP_HOST is not set'])).toBeNull();
  });

  it('a caps-only name counts only when it is already one of the part’s variables', () => {
    expect(missingVariable(['Error: TLS is required for this listener'])).toBeNull();
    expect(missingVariable(['JWT must be set'])).toBeNull();
    expect(missingVariable(['PORT is not set'], ['PORT'])?.key).toBe('PORT');
  });
});
