import type { DockerClient } from '@swarmy/core/docker';
import type { AgentConnection } from './connection';
import { createHealthProber } from './health-probes';

/** One health prober (and cache) per Docker client: folds `State.Health` into the snapshot. */
const probers = new WeakMap<DockerClient, ReturnType<typeof createHealthProber>>();
function proberFor(docker: DockerClient): ReturnType<typeof createHealthProber> {
  let p = probers.get(docker);
  if (!p) probers.set(docker, (p = createHealthProber((id) => docker.containerHealth(id))));
  return p;
}

export async function sendContainerList(docker: DockerClient, conn: AgentConnection): Promise<void> {
  try {
    const containers = await proberFor(docker)(await docker.listContainers(true));
    conn.send('containerList', { snapshotAt: Date.now(), containers });
  } catch {
    // docker unavailable
  }
}

/**
 * One service snapshot at a time per Docker client. The controller keeps
 * whichever snapshot arrives last, so two overlapping lists (the timer's and a
 * command's) could land out of order and put back labels a command just
 * changed. Chaining them means each list starts after the previous one is sent.
 */
const serviceChains = new WeakMap<DockerClient, Promise<unknown>>();
function oneAtATime<T>(docker: DockerClient, fn: () => Promise<T>): Promise<T> {
  const next = (serviceChains.get(docker) ?? Promise.resolve()).catch(() => undefined).then(fn);
  serviceChains.set(docker, next);
  return next;
}

async function collectServiceState(docker: DockerClient) {
  // swarmState is Docker-truth for "is this node a working swarm member"; the
  // controller uses it to avoid showing a connected-but-swarm-left node as a
  // healthy manager. isManager only holds when swarmState is active.
  const swarmState = await docker.swarmState();
  const isManager = swarmState === 'active' && (await docker.isManager());
  const services = isManager ? await docker.listServices() : [];
  return { snapshotAt: Date.now(), isManager, swarmState, services };
}

export function sendServiceState(docker: DockerClient, conn: AgentConnection): Promise<void> {
  return oneAtATime(docker, async () => {
    try {
      conn.send('serviceState', await collectServiceState(docker));
    } catch {
      // worker / docker unavailable
    }
  });
}

/**
 * Send the service snapshot, or throw. For a command whose result the
 * controller acts on at once (a label change admission reads), so the result
 * never claims success while the controller still holds the old labels.
 */
export function confirmServiceState(docker: DockerClient, conn: AgentConnection): Promise<void> {
  return oneAtATime(docker, async () => {
    const state = await collectServiceState(docker);
    if (!state.isManager) {
      throw new Error(`the change was made, but this node is not an active swarm manager (${state.swarmState}), so the controller could not be shown it`);
    }
    conn.send('serviceState', state);
  });
}

/** Live swarm node inventory (manager-only) — Docker-truth for node role/status/labels. */
export async function sendNodeList(docker: DockerClient, conn: AgentConnection): Promise<void> {
  try {
    if (!(await docker.isManager())) {
      // Not a manager (worker, or the swarm was left): send an EMPTY inventory
      // so the controller drops any stale self-view of this node — otherwise a
      // node that just left the swarm keeps showing its old `ready` manager row.
      conn.send('nodeList', { snapshotAt: Date.now(), nodes: [] });
      return;
    }
    const nodes = await docker.listNodes();
    conn.send('nodeList', { snapshotAt: Date.now(), nodes });
  } catch {
    // docker unavailable
  }
}

/** Push a fresh containers + services + nodes snapshot now (e.g. right after a deploy/scale). */
export function pushInventory(docker: DockerClient, conn: AgentConnection, opts: { services?: boolean } = {}): void {
  void sendContainerList(docker, conn);
  if (opts.services !== false) void sendServiceState(docker, conn);
  void sendNodeList(docker, conn);
}
