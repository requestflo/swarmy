import { describe, expect, it } from 'bun:test';
import { TRPCError } from '@trpc/server';
import { parseCompose, planComposeStack } from './stack.service';

/**
 * DR-060 / BR-106: a compose service with `build:` and no `image:` is refused
 * with why in plain words and the next action, and a code the dashboard and
 * REST can route on (`BUILD_NEEDED`). The live check names it before Deploy.
 */

const SOURCE = 'services:\n  web:\n    build: https://github.com/acme/shop.git#main\n    ports: ["8080:80"]\n  db:\n    image: postgres:17\n';

describe('a build: with no image: — BUILD_NEEDED, not a dead end (DR-060, BR-106)', () => {
  it('the deploy is refused with plain words, the repo, and BUILD_NEEDED', () => {
    let caught: unknown = null;
    try {
      planComposeStack(SOURCE, 'shop');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(TRPCError);
    expect((caught as TRPCError).code).toBe('BAD_REQUEST');
    expect(((caught as TRPCError).cause as unknown as { swarmyCode: string }).swarmyCode).toBe('BUILD_NEEDED');
    expect((caught as Error).message).toContain('Deploy it from its git repo (https://github.com/acme/shop)');
  });

  it('the live check names it before the person presses Deploy', () => {
    const r = parseCompose(SOURCE);
    expect(r.needsBuild).toEqual([
      { service: 'web', context: 'https://github.com/acme/shop.git#main', repo: 'https://github.com/acme/shop' },
    ]);
    expect(r.models.map((m) => m.name)).toEqual(['db']);
  });

  it('a compose with images says nothing about building', () => {
    expect(parseCompose('services:\n  web:\n    image: nginx:1.27\n').needsBuild).toBeUndefined();
  });
});
