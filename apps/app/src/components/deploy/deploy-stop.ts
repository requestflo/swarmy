import type { DeployStep } from './deploy-steps';

/**
 * PURE (BR-106 never stuck): a deploy that went out and then stopped, in
 * plain words, for when "why is my app down?" has no answer to give (the
 * certificate failed, or the part came back by the time swarmy looked). When
 * the diagnosis has an answer, its card says it instead (`deploy-stopped`).
 */

export interface DeployStopWords {
  headline: string;
  cause: string;
  /** The way forward that leads: start the part again, or check the address. */
  lead: 'retry' | 'address';
}

/** Does the diagnosis (`diagnosis.app`) speak for this step? Every step but the certificate is a part that won't start. */
export function diagnosisSpeaksFor(step: Pick<DeployStep, 'key'>): boolean {
  return step.key !== 'https';
}

export function deployStopWords(
  step: Pick<DeployStep, 'key' | 'title'>,
  facts: { part: string | null; host: string | null; certError: string | null; reading: 'error' | 'none' },
): DeployStopWords {
  if (step.key === 'https') {
    const said = facts.certError ? ` Let’s Encrypt said “${facts.certError.replace(/[.\s]+$/, '')}”.` : '';
    return {
      headline: `${facts.host ?? 'Its address'} has no HTTPS certificate yet.`,
      cause: `The certificate couldn’t be issued.${said} Usually the address doesn’t point at your server yet, or port 80 can’t be reached from the internet. The app itself is running.`,
      lead: 'address',
    };
  }
  const part = facts.part ?? 'It';
  return facts.reading === 'error'
    ? {
        headline: `${part} stopped at “${step.title}”.`,
        cause: 'swarmy couldn’t read why just now. Starting it again is safe: nothing about it changes.',
        lead: 'retry',
      }
    : {
        headline: `${part} stopped at “${step.title}”.`,
        cause: 'swarmy can’t see why yet: it isn’t failing right now. Starting it again is safe: nothing about it changes.',
        lead: 'retry',
      };
}
