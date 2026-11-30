import type { BlueprintParamsInput } from '@swarmy/core';

/**
 * "Change and redeploy" (BR-106 never stuck, DR-060): what a deploy was sent
 * with, so the person can go back to the form it came from with every value
 * kept, change what they need and deploy again. Kept in memory only, like
 * the deploy hand-off: a compose file or a template option may hold a value
 * that must never land in the URL, history state or storage. A reload loses it.
 */
export type DeployAgain =
  | { kind: 'template'; template: string; params: BlueprintParamsInput }
  | { kind: 'compose'; name: string; composeSource: string; envSource?: string };

const drafts = new Map<string, DeployAgain>();

const keyOf = (a: DeployAgain): string => (a.kind === 'template' ? `template:${a.template}` : 'compose');

/** Keep what this deploy was sent with, for the form it goes back to. */
export function keepDraft(again: DeployAgain): void {
  drafts.set(keyOf(again), again);
}

/** The values to put back in a template's Configure form, if the person came back to change them. */
export function templateDraft(template: string): BlueprintParamsInput | null {
  const d = drafts.get(`template:${template}`);
  return d?.kind === 'template' ? d.params : null;
}

/** The values to put back in the compose form, if the person came back to change them. */
export function composeDraft(): Extract<DeployAgain, { kind: 'compose' }> | null {
  const d = drafts.get('compose');
  return d?.kind === 'compose' ? d : null;
}

/** The deploy went out from the form again: its kept values are spent. */
export function dropDraft(kind: 'template' | 'compose', template?: string): void {
  drafts.delete(kind === 'template' ? `template:${template}` : 'compose');
}

/** The button's words and where it goes. PURE. */
export function againWords(a: DeployAgain): { label: string; tech: string } {
  return a.kind === 'template'
    ? { label: 'Change and redeploy', tech: `back to Configure ${a.template} with ${a.params.name}’s values · blueprints.deploy resume` }
    : { label: 'Change and redeploy', tech: `back to the compose file for ${a.name} · stacks.deployFromCompose` };
}
