import { describe, expect, it } from 'bun:test';
import { buildContextRepo, needsBuildWords, servicesNeedingBuild } from './needs-build';
import { composeToStack, ComposeStackError } from './to-stack';

describe('servicesNeedingBuild — a build: with no image: is named, with its repo (BR-106, DR-060)', () => {
  it('finds each service with build and no image, string or object form', () => {
    const doc = {
      services: {
        web: { build: '.' },
        api: { build: { context: 'https://github.com/acme/shop.git#main:api' } },
        db: { image: 'postgres:17' },
        tagged: { build: '.', image: 'registry.local/acme/tagged:1' },
      },
    };
    expect(servicesNeedingBuild(doc)).toEqual([
      { service: 'web', context: '.', repo: null },
      { service: 'api', context: 'https://github.com/acme/shop.git#main:api', repo: 'https://github.com/acme/shop' },
    ]);
  });

  it('reads a repo only from a remote git context', () => {
    expect(buildContextRepo('./api')).toBeNull();
    expect(buildContextRepo('git@github.com:acme/shop.git')).toBe('https://github.com/acme/shop');
    expect(buildContextRepo('https://gitlab.example.com/team/app')).toBe('https://gitlab.example.com/team/app');
    expect(buildContextRepo('https://example.com')).toBeNull();
    expect(buildContextRepo(null)).toBeNull();
  });

  it('says why in plain words and names the next action', () => {
    expect(needsBuildWords([{ service: 'web', context: '.', repo: null }])).toBe(
      "web is built from source (build: with no image:). A pasted compose file doesn't carry the source, so there's nothing to build from here. Deploy it from its git repo and swarmy builds it on your builder, or add an image: line that points at an image you've pushed.",
    );
    expect(
      needsBuildWords([
        { service: 'web', context: '.', repo: null },
        { service: 'api', context: 'x', repo: 'https://github.com/acme/shop' },
      ]),
    ).toContain('web and api are built from source');
    expect(needsBuildWords([{ service: 'api', context: 'x', repo: 'https://github.com/acme/shop' }])).toContain(
      'Deploy it from its git repo (https://github.com/acme/shop)',
    );
  });

  it('composeToStack refuses it with those words and a needs-build code', () => {
    let caught: unknown = null;
    try {
      composeToStack({ services: { web: { build: '.' } } }, 'shop');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ComposeStackError);
    expect((caught as ComposeStackError).code).toBe('needs-build');
    expect((caught as Error).message).toContain('web is built from source');
  });

  it('a service with neither build nor image keeps its own refusal', () => {
    expect(() => composeToStack({ services: { web: { ports: ['80:80'] } } }, 'shop')).toThrow('has no image');
  });
});
