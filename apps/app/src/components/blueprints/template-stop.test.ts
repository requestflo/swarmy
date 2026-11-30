import { describe, expect, it } from 'bun:test';
import type { BlueprintStepResultView } from '@swarmy/core';
import { stepCause, templateStop } from './template-stop';

const ok = (kind: BlueprintStepResultView['kind'], label: string): BlueprintStepResultView => ({ kind, label, status: 'succeeded', detail: label, error: null });
const failed = (kind: BlueprintStepResultView['kind'], label: string, error: string): BlueprintStepResultView => ({ kind, label, status: 'failed', detail: null, error });
const skipped = (kind: BlueprintStepResultView['kind'], label: string): BlueprintStepResultView => ({ kind, label, status: 'skipped', detail: null, error: null });

describe('templateStop — a stopped template run says where, why, and what is kept (BR-106, DR-060)', () => {
  it('names the step, the cause, what is kept, and leads with Retry when trying again can help', () => {
    const stop = templateStop({
      stackName: 'blog',
      steps: [
        ok('db.provision', 'Postgres database main'),
        ok('secret', 'Generate secret blog-key'),
        failed('stack.deploy', 'Deploy stack blog (2 services)', 'agent did not respond in time'),
        skipped('ingress.route', 'Route blog.example.com'),
      ],
    });
    expect(stop).toEqual({
      step: failed('stack.deploy', 'Deploy stack blog (2 services)', 'agent did not respond in time'),
      index: 2,
      headline: 'blog stopped at “Start the app”.',
      cause: 'The server didn’t answer in time. It’s usually busy starting something, so try again.',
      kept: 'Already made, and kept: its database and its generated passwords.',
      plan: 'Retry runs it again from “Start the app”, reusing what’s already made.',
      lead: 'retry',
    });
  });

  it('with nothing made yet, it says nothing is kept', () => {
    const stop = templateStop({ stackName: 'blog', steps: [failed('db.provision', 'Postgres database main', 'node n1 is offline')] });
    expect(stop?.kept).toBeNull();
    expect(stop?.plan).toBe('Retry runs it again from “Create its database”.');
    expect(stop?.cause).toBe('The server swarmy deploys through is offline. Try again once it’s back.');
  });

  it('nothing failed: no stop', () => {
    expect(templateStop({ stackName: 'blog', steps: [ok('stack.deploy', 'Deploy')] })).toBeNull();
  });
});

describe('stepCause — Change and redeploy leads when the same values would stop again (BR-106)', () => {
  it('an image that doesn’t exist, a refusal by role or a taken name: change, not retry', () => {
    expect(stepCause({ kind: 'stack.deploy', error: 'image pull failed: manifest unknown' }).retry).toBe(false);
    expect(stepCause({ kind: 'stack.deploy', error: 'not permitted: stack.deploy' })).toEqual({
      words: 'Your role isn’t allowed to do this step. Someone with deploy rights can retry it.',
      retry: false,
    });
    expect(stepCause({ kind: 'stack.deploy', error: 'stack "blog" already exists — pick another name' }).retry).toBe(false);
  });

  it('a registry hiccup or a part still starting: retry', () => {
    expect(stepCause({ kind: 'stack.deploy', error: 'toomanyrequests: You have reached your pull rate limit' }).retry).toBe(true);
    expect(stepCause({ kind: 'cache.provision', error: 'cache "main" from the earlier try isn’t running yet, so swarmy can’t reuse it. Try again in a minute.' }).retry).toBe(true);
  });

  it('an unknown error is quoted, never dropped', () => {
    expect(stepCause({ kind: 'bucket', error: 'garage said no' }).words).toBe('It said “garage said no.”');
  });
});
