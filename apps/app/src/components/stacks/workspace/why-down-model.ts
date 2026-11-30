import { looksSecret, memoryWords, type AppDiagnosis, type DiagnosisFix, type UpdateServiceInput } from '@swarmy/core';
import type { Tone } from '@/components/calm';

/**
 * Pure helpers for the "why it's down" card (BR-106, BR-110): which tone,
 * where the last printed lines show, the tech line for each fix, and the
 * exact `services.update` input a memory fix sends.
 */

export type MemoryFix = Extract<DiagnosisFix, { kind: 'memory' }>;

/** Down is crimson; partly down is amber. */
export function whyDownTone(d: Pick<AppDiagnosis, 'state'>): Tone {
  return d.state === 'down' ? 'bad' : 'warn';
}

/** The value field is masked unless the person chose to show it, whatever the value looks like (BR-010). */
export function valueFieldType(shown: boolean): 'text' | 'password' {
  return shown ? 'text' : 'password';
}

/** What the card says once a version is put back. */
export function putBackWords(label: string): string {
  return `Putting ${label} back, one copy at a time.`;
}

/** With no diagnosis while the app needs you: the resilience gap if there is one, else "Needs you". */
export function whyDownFallback(problems: readonly unknown[] | undefined): 'resilience' | 'needs-you' {
  return problems && problems.length > 0 ? 'resilience' : 'needs-you';
}

/** The last lines lead at Summary when they are all swarmy has; otherwise they wait for Controls. */
export function tailAtSummary(d: Pick<AppDiagnosis, 'rule' | 'quote' | 'logTail'>): boolean {
  if (d.logTail.length === 0) return false;
  return d.rule === 'unknown' || (d.rule === 'crash' && !d.quote);
}

/**
 * A secret-looking name OR value (a URL with a password, a token) is stored
 * as a secret, write-only; the rest as a plain variable (BR-010). Decided
 * when the person submits, from what they typed.
 */
export function variableKind(key: string, value = ''): 'secret' | 'plain' {
  return looksSecret(key, value) ? 'secret' : 'plain';
}

/**
 * Names the cause on screen (the part, the rule, the fix). When it changes,
 * the last fix's outcome is cleared, so a stale "done" never sits beside a new cause.
 */
export function diagnosisCauseKey(d: Pick<AppDiagnosis, 'part' | 'rule' | 'fix'> | null): string {
  return d ? `${d.part.id}:${d.rule}:${d.fix.kind}` : '';
}

/** The card's eyebrow: "Why it’s down" only when nothing is running. */
export function whyDownEyebrow(d: Pick<AppDiagnosis, 'state'>): string {
  return d.state === 'down' ? 'Why it’s down' : 'What’s wrong';
}

/**
 * The memory fix as `services.update` input: the new limit, with the CPU
 * limit carried (a side sent is authoritative, so leaving cpus out would clear it).
 */
export function memoryUpdate(fix: MemoryFix): Pick<UpdateServiceInput, 'id' | 'resources'> {
  return {
    id: fix.serviceId,
    resources: { limits: { memoryBytes: fix.toBytes, ...(fix.cpus !== null ? { cpus: fix.cpus } : {}) } },
  };
}

/** The Controls line: which existing action the fix runs. */
export function fixTech(fix: DiagnosisFix): string {
  switch (fix.kind) {
    case 'memory':
      return `services.update · ${fix.part} limits.memory ${memoryWords(fix.fromBytes)} → ${memoryWords(fix.toBytes)} · rolling`;
    case 'set-variable':
      return `services.setSecretVar (env delivery) when the name or value looks secret, else services.update env · ${fix.key} on ${fix.serviceName} · rolling`;
    case 'rollback':
      return `releases.rollback · redeploys ${fix.release.images.map((i) => i.image).join(', ') || fix.release.id} as a new release`;
    case 'retry':
      return `services.restart · ${fix.part} · service update --force`;
    case 'open':
      return fix.place === 'registry' ? 'CI & registry · pull-through cache login' : fix.place === 'variables' ? 'Config › Variables & secrets' : 'the part’s settings';
  }
}
