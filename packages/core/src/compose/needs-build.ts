/**
 * A compose service with `build:` and no `image:` (BR-106 never stuck,
 * DR-060). Swarm runs images; it can't build one from a pasted file, because
 * the build context (the folder with the Dockerfile) isn't there. swarmy's
 * build path (DR-012, builds run on your own builder nodes; DR-013, Railpack)
 * starts from a git repo, so the way forward is "deploy it from its git
 * repo", with the repo named when the compose already points at one. PURE.
 */

export interface NeedsBuild {
  /** The compose service key (`web`). */
  service: string;
  /** Its build context as written (`.`, `./api`, a git URL), or null. */
  context: string | null;
  /**
   * The repo, when the context is a remote git URL
   * (`https://github.com/acme/shop.git#main:api` → `https://github.com/acme/shop`).
   */
  repo: string | null;
}

const asObj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** A remote git build context's repo URL, or null for a local folder (or a URL that isn't owner/repo). */
export function buildContextRepo(context: string | null): string | null {
  if (!context) return null;
  const c = context.trim().replace(/#.*$/, '');
  const scp = /^git@([^:/]+):([^/]+\/[^/]+?)(?:\.git)?$/.exec(c);
  if (scp) return `https://${scp[1]}/${scp[2]}`;
  const url = /^(?:https?|git|ssh):\/\/(?:[^@/]+@)?([^/]+)\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(c);
  return url ? `https://${url[1]}/${url[2]}/${url[3]}` : null;
}

/** Every service that has a `build:` and no `image:`, in file order. */
export function servicesNeedingBuild(doc: unknown): NeedsBuild[] {
  const services = asObj(asObj(doc)?.services) ?? {};
  const out: NeedsBuild[] = [];
  for (const [service, raw] of Object.entries(services)) {
    const svc = asObj(raw) ?? {};
    if (svc.build == null) continue;
    if (svc.image != null && String(svc.image).trim() !== '') continue;
    const build = svc.build;
    const context = typeof build === 'string' ? build : typeof asObj(build)?.context === 'string' ? String(asObj(build)!.context) : null;
    out.push({ service, context, repo: buildContextRepo(context) });
  }
  return out;
}

/** The refusal, in plain words, with the next action (BR-106). */
export function needsBuildWords(list: readonly NeedsBuild[]): string {
  const names = list.map((n) => n.service);
  const who = names.length === 1 ? `${names[0]} is` : `${names.slice(0, -1).join(', ')} and ${names.at(-1)} are`;
  const repo = list.find((n) => n.repo)?.repo;
  const next = repo
    ? `Deploy it from its git repo (${repo}) and swarmy builds it on your builder, or add an image: line that points at an image you've pushed.`
    : 'Deploy it from its git repo and swarmy builds it on your builder, or add an image: line that points at an image you\'ve pushed.';
  return `${who} built from source (build: with no image:). A pasted compose file doesn't carry the source, so there's nothing to build from here. ${next}`;
}
