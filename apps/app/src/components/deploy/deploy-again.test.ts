import { describe, expect, it } from 'bun:test';
import { againWords, composeDraft, dropDraft, keepDraft, templateDraft } from './deploy-again';

describe('Change and redeploy keeps every value (BR-106, DR-060)', () => {
  it('a template’s values come back for that template only, until it deploys again', () => {
    const params = { name: 'blog', size: 'm' as const, options: { title: 'Notes' }, domain: 'blog.example.com' };
    keepDraft({ kind: 'template', template: 'ghost', params });
    expect(templateDraft('ghost')).toEqual(params);
    expect(templateDraft('n8n')).toBeNull();
    dropDraft('template', 'ghost');
    expect(templateDraft('ghost')).toBeNull();
  });

  it('a compose file and its variables come back to the compose form', () => {
    keepDraft({ kind: 'compose', name: 'shop', composeSource: 'services: {}', envSource: 'TAG=1' });
    expect(composeDraft()).toEqual({ kind: 'compose', name: 'shop', composeSource: 'services: {}', envSource: 'TAG=1' });
    dropDraft('compose');
    expect(composeDraft()).toBeNull();
  });

  it('says where it goes at Controls', () => {
    expect(againWords({ kind: 'template', template: 'ghost', params: { name: 'blog', size: 'm', options: {} } })).toEqual({
      label: 'Change and redeploy',
      tech: 'back to Configure ghost with blog’s values · blueprints.deploy resume',
    });
  });
});
