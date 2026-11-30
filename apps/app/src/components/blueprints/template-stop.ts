import { pullFailure, type BlueprintDeployResultView, type BlueprintStepKind, type BlueprintStepResultView } from '@swarmy/core';

/**
 * PURE (BR-106 never stuck, DR-060 a template is retried from its failed
 * step): a template run that stopped before the app went out, in plain
 * words. Which step stopped it, why, what already finished (and is reused by
 * a retry rather than made again), and which way forward leads: Retry from
 * the failed step when trying again can help, Change and redeploy when the
 * same values would stop in the same place.
 */

export interface TemplateStop {
  /** The step that failed and its place in the run. */
  step: BlueprintStepResultView;
  index: number;
  /** The sentence headline. */
  headline: string;
  /** Why, in plain words. */
  cause: string;
  /** What already finished and is reused (null when nothing did). */
  kept: string | null;
  /** What Retry from the failed step does. */
  plan: string;
  /** The coral way forward. */
  lead: 'retry' | 'change';
}

/** Each step, in Summary words (the server's label, with its glossary words, waits for Controls). */
const STEP: Record<BlueprintStepKind, string> = {
  'db.provision': 'Create its database',
  'cache.provision': 'Create its cache',
  bucket: 'Create its storage bucket',
  secret: 'Make its passwords',
  'stack.deploy': 'Start the app',
  'ingress.route': 'Give it its address',
};

/** What each step makes, in Summary words. */
const MAKES: Record<BlueprintStepKind, string> = {
  'db.provision': 'its database',
  'cache.provision': 'its cache',
  bucket: 'its storage bucket',
  secret: 'its generated passwords',
  'stack.deploy': 'the app itself',
  'ingress.route': 'its address',
};

/** A plain cause for a step's error. `retry`: would trying again as it is help? */
export function stepCause(step: Pick<BlueprintStepResultView, 'kind' | 'error'>): { words: string; retry: boolean } {
  const err = (step.error ?? '').trim();
  if (!err) return { words: 'It stopped without saying why.', retry: true };
  const pull = pullFailure(err);
  if (pull === 'rate-limit') {
    return { words: 'Docker Hub refused the download: it caps servers that aren’t signed in. Try again in a while, or add a Docker Hub login.', retry: true };
  }
  if (pull === 'registry-error') return { words: 'The image registry answered with an error. It usually passes, so try again.', retry: true };
  if (pull === 'missing') {
    return { words: 'The server can’t download the image: the image or its version doesn’t exist, or swarmy has no login for its registry.', retry: false };
  }
  if (/did not respond in time|timed? ?out|timeout/i.test(err)) {
    return { words: 'The server didn’t answer in time. It’s usually busy starting something, so try again.', retry: true };
  }
  if (/offline|no online manager/i.test(err)) return { words: 'The server swarmy deploys through is offline. Try again once it’s back.', retry: true };
  if (/not permitted|forbidden/i.test(err)) {
    return { words: 'Your role isn’t allowed to do this step. Someone with deploy rights can retry it.', retry: false };
  }
  if (/already exists|uses the name/i.test(err)) return { words: `${quote(err)} Pick another name.`, retry: false };
  if (/isn.t running yet|start it first|no running member/i.test(err)) {
    return { words: `${quote(err)} It’s usually still starting.`, retry: true };
  }
  return { words: `It said ${quote(err)}`, retry: true };
}

const quote = (s: string, max = 220): string => {
  const t = s.length > max ? `${s.slice(0, max - 1)}…` : s;
  return /[.!?]$/.test(t) ? `“${t}”` : `“${t}.”`;
};

/** "its database and its generated passwords". */
function list(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** The stopped run in plain words, or null when nothing failed. */
export function templateStop(result: Pick<BlueprintDeployResultView, 'stackName' | 'steps'>): TemplateStop | null {
  const index = result.steps.findIndex((s) => s.status === 'failed');
  const step = result.steps[index];
  if (!step) return null;
  const done = result.steps.slice(0, index).filter((s) => s.status === 'succeeded');
  const made = [...new Set(done.map((s) => MAKES[s.kind]))];
  const cause = stepCause(step);
  const kept = made.length ? `Already made, and kept: ${list(made)}.` : null;
  const at = STEP[step.kind];
  return {
    step,
    index,
    headline: `${result.stackName} stopped at “${at}”.`,
    cause: cause.words,
    kept,
    plan: made.length ? `Retry runs it again from “${at}”, reusing what’s already made.` : `Retry runs it again from “${at}”.`,
    lead: cause.retry ? 'retry' : 'change',
  };
}
