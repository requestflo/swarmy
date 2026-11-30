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
 * Service snapshots, at most one running and one waiting per Docker client
 * (BR-008). The controller keeps whichever snapshot arrives last, so two
 * overlapping lists could land out of order and put back labels a command
 * just changed. A caller that finds one waiting joins it: it hasn't started
 * listing yet, so it will see every change made before the call.
 */
type ServiceState = Awaited<ReturnType<typeof collectServiceState>>;
const lanes = new WeakMap<DockerClient, { running: Promise<unknown> | null; waiting: Promise<ServiceState> | null }>();

function serviceSnapshot(docker: DockerClient, conn: AgentConnection): Promise<ServiceState> {
  let lane = lanes.get(docker);
  if (!lane) lanes.set(docker, (lane = { running: null, waiting: null }));
  if (lane.waiting) return lane.waiting;
  const l = lane;
  const waiting = (l.running ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => {
      l.waiting = null;
      const run = collectServiceState(docker).then((state) => {
        conn.send('serviceState', state);
        return state;
      });
      l.running = run;
      void run.catch(() => undefined).finally(() => {
        if (l.running === run) l.running = null;
      });
      return run;
    });
  l.waiting = waiting;
  return waiting;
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

export async function sendServiceState(docker: DockerClient, conn: AgentConnection): Promise<void> {
  try {
    await serviceSnapshot(docker, conn);
  } catch {
    // worker / docker unavailable
  }
}

/** A change was applied but the controller couldn't be shown it. */
export class UnconfirmedError extends Error {
  readonly code = 'E_UNCONFIRMED';
}

/**
 * Show the controller a snapshot taken after this call, or throw
 * `E_UNCONFIRMED`. For a command whose result the controller acts on at once
 * (a label admission reads), so the result never claims success while the
 * controller still holds the old labels (BR-008).
 */
export async function confirmServiceState(docker: DockerClient, conn: AgentConnection): Promise<void> {
  let state: ServiceState;
  try {
    state = await serviceSnapshot(docker, conn);
  } catch (e) {
    throw new UnconfirmedError(`the change was made, but the services could not be listed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!state.isManager) {
    throw new UnconfirmedError(`the change was made, but this node is not an active swarm manager (${state.swarmState}), so the controller could not be shown it`);
  }
  if (!conn.connected) throw new UnconfirmedError('the change was made, but the connection to the controller closed');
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
