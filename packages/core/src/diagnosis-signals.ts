/**
 * "Why is my app down?" — the readers that pull one fact out of what Docker
 * already gives swarmy without any telemetry: a Swarm task's error, the last
 * lines a part printed, its health probes. PURE and browser-safe (the demo
 * runs the same rules). The rules that turn these facts into a cause and a
 * fix are in `diagnosis.ts`. BR-106, BR-111 (rules first, no model needed).
 */
import { CACHE_FAILURE_CAUSE, HUB_RATE_LIMIT_CAUSE } from './pull-errors';

/** The exit code in a task error: Swarm's "task: non-zero exit (137)" or swarmy's "exit code 137". */
export function exitCodeOf(err: string | undefined): number | null {
  if (!err) return null;
  const m = /non-zero exit \((\d{1,3})\)/.exec(err) ?? /\bexit(?:ed)? (?:with )?(?:code|status)[:\s]*(\d{1,3})\b/i.exec(err);
  return m ? Number(m[1]) : null;
}

/** SIGKILL: what the kernel's out-of-memory killer (and a memory limit) sends. */
export const KILLED_EXIT_CODE = 137;

const MEMORY_LINES: RegExp[] = [
  /JavaScript heap out of memory/i,
  /java\.lang\.OutOfMemoryError/,
  /\bMemoryError\b/,
  /fatal error: runtime: out of memory/,
  /\bCannot allocate memory\b/i,
  /\bout of memory\b/i,
  /\boom[- ]?kill/i,
];

/** The last line that says the process ran out of memory, if any. */
export function memoryLine(lines: readonly string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (MEMORY_LINES.some((re) => re.test(l))) return l;
  }
  return null;
}

/** Docker or the task said "out of memory" in so many words. */
export function errorSaysMemory(err: string | undefined): boolean {
  return !!err && (/\boom/i.test(err) || /out of memory/i.test(err));
}

/** Upper-snake variable names only: lower-case words in a sentence are never a variable. */
const VAR_NAME = /^[A-Z][A-Z0-9_]{1,}$/;
/** A caps-only name with no underscore (TLS, JWT, PORT) is often an acronym, not a variable. */
const HAS_UNDERSCORE = /_/;

/**
 * How apps say a variable is missing (each captures the name). Matched
 * case-insensitively, then the capture must be UPPER_SNAKE, so "the database
 * is not set up" never reads as a variable.
 */
const MISSING_VAR: RegExp[] = [
  // "Missing required environment variable: DATABASE_URL", "missing env var DATABASE_URL"
  /missing (?:required )?(?:env(?:ironment)?|config(?:uration)?) ?(?:var(?:iable)?s?|key|setting)?[\s:=]+["'`]?([A-Z][A-Z0-9_]+)/i,
  // "environment variable DATABASE_URL is not set", "env var "X" is required"
  /env(?:ironment)? ?var(?:iable)? ["'`]?([A-Z][A-Z0-9_]+)["'`]? (?:is )?(?:not set|not defined|missing|required|undefined|empty|must be set|was not provided)/i,
  // "DATABASE_URL is not set", "SECRET_KEY_BASE must be set", "X is required but was not provided"
  /(?:^|[^A-Za-z0-9_])["'`]?([A-Z][A-Z0-9_]*_[A-Z0-9_]+|[A-Z]{3,})["'`]? (?:env(?:ironment)? ?var(?:iable)? )?(?:is not set|must be set|is required|is missing|is undefined|not set in (?:the )?env)/,
  // Python: KeyError: 'DATABASE_URL'
  /KeyError: ["']([A-Z][A-Z0-9_]+)["']/,
  // Ruby: key not found: "SECRET_KEY_BASE"
  /key not found: ["']([A-Z][A-Z0-9_]+)["']/,
  // Go envconfig: required key DATABASE_URL missing value
  /required key ([A-Z][A-Z0-9_]+) missing value/i,
  // zod / t3-env: "DATABASE_URL: Required"
  /\b([A-Z][A-Z0-9_]*_[A-Z0-9_]+): Required\b/,
];

/** A line logged at a level below error: `WARN …`, `[info]`, `level=warn`, `"level":"warn"`, glog's `W1130 …`. */
const LEVEL_PREFIX =
  /^\s*(?:[\d:.TZ+/-]+\s+)*(?:\[?(?:warn(?:ing)?|info|notice|debug)\]?(?:[:\s]|$))/i;
const LEVEL_FIELD = /\blevel=["']?(?:warn(?:ing)?|info|notice|debug)\b|"level"\s*:\s*"(?:warn(?:ing)?|info|notice|debug)"/i;
const GLOG_PREFIX = /^\s*[WI]\d{4} /;
/** Words that say the app carries on without it ("…, error reporting disabled"). */
const CARRIES_ON = /\b(disabled|skipping|skipped|ignored|optional|falling back|using (?:the )?default)\b/i;

/** Only warns: a below-error level prefix, or "carries on" words AFTER the variable is named. */
function onlyWarns(line: string, key: string): boolean {
  if (LEVEL_PREFIX.test(line) || LEVEL_FIELD.test(line) || GLOG_PREFIX.test(line)) return true;
  const after = line.slice(line.indexOf(key) + key.length);
  return CARRIES_ON.test(after);
}

/**
 * The variable the last lines say is missing, and the line that said it.
 * Warnings don't count. A caps-only name with no underscore counts only when
 * it is already one of the part's variable names (`known`), so an acronym
 * ("TLS is required") never reads as a variable.
 */
export function missingVariable(
  lines: readonly string[],
  known: readonly string[] = [],
): { key: string; line: string } | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    for (const re of MISSING_VAR) {
      const key = re.exec(line)?.[1];
      if (!key || !VAR_NAME.test(key)) continue;
      if (!HAS_UNDERSCORE.test(key) && !known.includes(key)) continue;
      if (onlyWarns(line, key)) continue;
      return { key, line };
    }
  }
  return null;
}

/** Pull wording only: a bare "denied:" or "unauthorized:" also ends container-start errors. */
const PULL_FAILED =
  /no such image|manifest unknown|manifest for .+ not found|pull access denied|denied: requested access|failed to resolve reference|repository does not exist|error pulling image|unauthorized: authentication required|no basic auth credentials|toomanyrequests/i;
/** The container was created and failed to START (OCI runtime, exec): the image is there. */
const START_FAILED = /starting container failed|OCI runtime|exec format error|exec: "/i;

/**
 * `rate-limit`: Docker Hub refused an anonymous pull (a Hub login fixes it).
 * `registry-error`: a registry or the pull-through cache answered with an
 * error (it usually passes; retry). `missing`: the image or tag isn't there,
 * or there is no login for it.
 */
export type PullFailure = 'rate-limit' | 'registry-error' | 'missing';

const HUB_HOSTS = new Set(['docker.io', 'index.docker.io', 'registry-1.docker.io']);

/** An image from Docker Hub: no registry host in its name, or a Hub host. */
export function isDockerHubImage(image: string): boolean {
  const first = image.split('/')[0] ?? '';
  const hasHost = image.includes('/') && (first.includes('.') || first.includes(':') || first === 'localhost');
  return !hasHost || HUB_HOSTS.has(first);
}

/**
 * A task error that means the image couldn't be downloaded
 * (`explainImagePullError` already ran). Only a Docker Hub image can be
 * rate-limited by Docker Hub; any other refusal or 5xx is a registry error.
 */
export function pullFailure(err: string | undefined, image = ''): PullFailure | null {
  if (!err) return null;
  const hub = isDockerHubImage(image);
  if (err.startsWith(HUB_RATE_LIMIT_CAUSE)) return hub ? 'rate-limit' : 'registry-error';
  if (err.startsWith(CACHE_FAILURE_CAUSE)) return 'registry-error';
  if (START_FAILED.test(err)) return null;
  if (/toomanyrequests/i.test(err)) return hub ? 'rate-limit' : 'registry-error';
  return PULL_FAILED.test(err) ? 'missing' : null;
}

const ERROR_LINE = /\b(error|fatal|panic|exception|traceback|refused|failed|cannot|can't|unable)\b/i;

/** The last line that reads like the reason it stopped (an error, a panic), if any. */
export function errorLine(lines: readonly string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (ERROR_LINE.test(lines[i]!)) return lines[i]!;
  }
  return null;
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

/** Log chunks → clean lines: split on newlines, drop colour codes and blanks, keep the last `max`. */
export function tailLines(chunks: readonly string[], max: number): string[] {
  if (!(max > 0)) return [];
  const out: string[] = [];
  for (const c of chunks) {
    for (const raw of c.split(/\r?\n/)) {
      const l = raw.replace(ANSI, '').trimEnd();
      if (l.trim()) out.push(l.length > 400 ? `${l.slice(0, 399)}…` : l);
    }
  }
  return out.slice(-max);
}

/** A health check's command as a person would type it: `["CMD", "wget", "-qO-", "…"]` → `wget -qO- …`. */
export function healthCommand(test: readonly string[] | null | undefined): string | null {
  if (!test?.length || test[0] === 'NONE') return null;
  const [head, ...rest] = test;
  if (head === 'CMD-SHELL') return rest.join(' ') || null;
  if (head === 'CMD') return rest.join(' ') || null;
  return test.join(' ');
}
