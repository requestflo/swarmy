import type { DemoHandler, DemoStore, DemoSubHandler, DomainResolvers } from './types';
import { core } from './resolvers/core';
import { inventory } from './resolvers/inventory';
import { ingress } from './resolvers/ingress';
import { ingressCerts } from './resolvers/ingress-certs';
import { ingressCaa } from './resolvers/ingress-caa';
import { ingressEdges } from './resolvers/ingress-edges';
import { ingressAsks } from './resolvers/ingress-asks';
import { cicd } from './resolvers/cicd';
import { cicdRegistryUsage } from './resolvers/cicd-registry-usage';
import { gitconnections } from './resolvers/gitconnections';
import { gitconnectionsGitea } from './resolvers/gitconnections-gitea';
import { apps } from './resolvers/apps';
import { mesh } from './resolvers/mesh';
import { observability } from './resolvers/observability';
import { errors } from './resolvers/errors';
import { geo } from './resolvers/geo';
import { clusterZone } from './resolvers/cluster-zone';
import { geoSimulate } from './resolvers/geo-simulate';
import { data } from './resolvers/data';
import { backupHistory } from './resolvers/backup-history';
import { access } from './resolvers/access';
import { infraextra } from './resolvers/infraextra';
import { cache } from './resolvers/cache';
import { buckets } from './resolvers/buckets';
import { bucketRules } from './resolvers/bucket-rules';
import { queues } from './resolvers/queues';
import { appaccess } from './resolvers/appaccess';
import { appaccessSignIns } from './resolvers/appaccess-signins';
import { jobs } from './resolvers/jobs';
import { webhookgw } from './resolvers/webhookgw';
import { alerts } from './resolvers/alerts';
import { alertsDisk } from './resolvers/alerts-disk';
import { alertsQueues } from './resolvers/alerts-queues';
import { nodeStatsHistory } from './resolvers/node-stats-history';
import { dataHistory } from './resolvers/data-history';
import { incidents } from './resolvers/incidents';
import { incidentHold } from './resolvers/incident-hold';
import { estateUptimeDemo } from './resolvers/estate-uptime';
import { statuspages } from './resolvers/statuspages';
import { releases } from './resolvers/releases';
import { diagnosis } from './resolvers/diagnosis';
import { rollbackTiming } from './resolvers/rollback-timing';
import { registrypolicy } from './resolvers/registrypolicy';
import { registrypolicySigning } from './resolvers/registrypolicy-signing';
import { registrycreds } from './resolvers/registrycreds';
import { secretsmgr } from './resolvers/secretsmgr';
import { configsmgr } from './resolvers/configsmgr';
import { exposure } from './resolvers/exposure';
import { guardrails } from './resolvers/guardrails';
import { guardrailsTally } from './resolvers/guardrails-tally';
import { auditlog } from './resolvers/auditlog';
import { cost } from './resolvers/cost';
import { resilience } from './resolvers/resilience';
import { resilienceLive } from './resolvers/resilience-live';
import { dbRestoreCopy } from './resolvers/db-restore-copy';
import { appRestoreDemo } from './resolvers/app-restore';
import { dbWritesDemo } from './resolvers/db-writes';
import { dbPitrWindow } from './resolvers/db-pitr-window';
import { backupDownload } from './resolvers/backup-download';
import { dbWalCheck } from './resolvers/db-wal-check';
import { dbRestoreProgress } from './resolvers/db-restore-progress';
import { backupCopyLag } from './resolvers/backup-copy-lag';
import { dbBackupCopy } from './resolvers/db-backup-copy';
import { dbOnePlace } from './resolvers/db-one-place';
import { dbBackupEngines } from './resolvers/db-backup-engines';
import { controllerstore } from './resolvers/controllerstore';
import { platform } from './resolvers/platform';
import { swarmkv } from './resolvers/swarmkv';
import { blueprints } from './resolvers/blueprints';
import { searchsvc } from './resolvers/searchsvc';
import { searchsvcIndexes } from './resolvers/searchsvc-indexes';
import { searchsvcKey } from './resolvers/searchsvc-key';
import { vector } from './resolvers/vector';
import { ai } from './resolvers/ai';
import { aiCache } from './resolvers/ai-cache';
import { email } from './resolvers/email';
import { emailPort25 } from './resolvers/email-port25';
import { disks } from './resolvers/disks';
import { security } from './resolvers/security';
import { rum } from './resolvers/rum';
import { rumFunnel } from './resolvers/rum-funnel';
import { studio } from './resolvers/studio';
import { pgExtensions } from './resolvers/pg-extensions';
import { pgReplication } from './resolvers/pg-replication';
import { pgMemoryDemo } from './resolvers/pg-memory';
import { pgPoolerDemo } from './resolvers/pg-pooler';
import { pgSwitchoverDemo } from './resolvers/pg-switchover';
import { studioSlow } from './resolvers/studio-slow';
import { studioIndexes } from './resolvers/studio-indexes';
import { gaps } from './resolvers/gaps';
import { serviceSettings } from './resolvers/service-settings';
import { serviceHealth } from './resolvers/service-health';
import { deployEvents } from './resolvers/deploy-events';
import { firstLook } from './resolvers/first-look';
import { inviteLinks } from './resolvers/invite-links';
import { ssoOnly } from './resolvers/sso-only';
import { invitePreview } from './resolvers/invite-preview';
import { traffic } from './resolvers/traffic';
import { stackLinks } from './resolvers/stack-links';
import { scaling } from './resolvers/scaling';
import { movesDemo } from './resolvers/moves';
import { movesUndoDemo } from './resolvers/moves-undo';
import { addCopyDemo } from './resolvers/add-copy';
import { meshGrants } from './resolvers/mesh-grants';
import { meshMtu } from './resolvers/mesh-mtu';
import { meshLinks } from './resolvers/mesh-links';
import { meshRules } from './resolvers/mesh-rules';
import { phoneHome } from './resolvers/phone-home';
import { placementDemo } from './resolvers/placement-demo';
import { volumeSizesDemo } from './resolvers/volume-sizes';
import { jobsYesterday } from './resolvers/jobs-yesterday';
import { appEnvironments } from './resolvers/app-environments';
import { appPreviews } from './resolvers/app-previews';
import { edgeGeoip } from './resolvers/edge-geoip';
import { appsConfigFile } from './resolvers/apps-config-file';
import { appClone } from './resolvers/app-clone';
import { appCloneRemove } from './resolvers/app-clone-remove';
import { appsConvert } from './resolvers/apps-convert';
import { appsPlanDiff } from './resolvers/apps-plan-diff';
import { appsDeclaredEnv } from './resolvers/apps-declared-env';
import { herokuImport } from './resolvers/heroku-import';

/**
 * Assembles every per-domain resolver module into flat lookup tables for the demo
 * link. Add a new domain by importing its module and listing it in MODULES — its
 * handlers/subscriptions/seed merge in automatically.
 */
const MODULES: DomainResolvers[] = [
  core,
  inventory,
  ingress,
  ingressCerts,
  ingressCaa,
  ingressEdges,
  ingressAsks,
  cicd,
  cicdRegistryUsage,
  gitconnections,
  gitconnectionsGitea,
  apps,
  mesh,
  observability,
  errors,
  geo,
  clusterZone,
  geoSimulate,
  data,
  backupHistory,
  access,
  infraextra,
  cache,
  buckets,
  bucketRules,
  queues,
  appaccess,
  appaccessSignIns,
  jobs,
  webhookgw,
  alerts,
  alertsDisk,
  alertsQueues,
  nodeStatsHistory,
  dataHistory,
  incidents,
  incidentHold,
  estateUptimeDemo,
  statuspages,
  releases,
  diagnosis,
  rollbackTiming,
  registrypolicy,
  registrypolicySigning,
  registrycreds,
  secretsmgr,
  configsmgr,
  exposure,
  guardrails,
  guardrailsTally,
  auditlog,
  cost,
  resilience,
  resilienceLive,
  dbRestoreCopy,
  appRestoreDemo,
  dbWritesDemo,
  dbPitrWindow,
  backupDownload,
  dbWalCheck,
  dbBackupEngines,
  controllerstore,
  platform,
  swarmkv,
  blueprints,
  searchsvc,
  searchsvcIndexes,
  searchsvcKey,
  vector,
  ai,
  aiCache,
  email,
  emailPort25,
  disks,
  security,
  studio,
  pgExtensions,
  pgReplication,
  // Wraps data's db.get (each cluster's memory), so it comes after it.
  pgMemoryDemo,
  studioSlow,
  studioIndexes,
  rum,
  rumFunnel,
  gaps,
  serviceSettings,
  serviceHealth,
  deployEvents,
  firstLook,
  inviteLinks,
  ssoOnly,
  invitePreview,
  traffic,
  stackLinks,
  // Wraps stack-links' db.inject (the pooler path), so it comes after it.
  pgPoolerDemo,
  // Reads the pooler's wired apps and the demo db.replication.
  pgSwitchoverDemo,
  scaling,
  movesDemo,
  // Overrides gaps' empty decommission.oldCopies with the copies demo moves keep.
  movesUndoDemo,
  addCopyDemo,
  meshGrants,
  meshMtu,
  meshLinks,
  meshRules,
  // Wraps core's nodes.list and infraextra's generateJoinToken, so it comes after both.
  phoneHome,
  placementDemo,
  volumeSizesDemo,
  jobsYesterday,
  appEnvironments,
  appPreviews,
  edgeGeoip,
  appsConfigFile,
  // Wraps apps' apps.list (clones marked as the dashboard's), so it comes after it.
  appClone,
  appCloneRemove,
  appsConvert,
  // Wraps apps' apps.plan (adds the Graph's topology), so it comes after it.
  appsPlanDiff,
  appsDeclaredEnv,
  herokuImport,
  // Wraps data's dbBackups.restore and dbRestoreCopy's restoreAsCopy, so it comes after both.
  dbRestoreProgress,
  // Its seed adds a second copy to data's schedules, so it comes after data.
  backupCopyLag,
  // Wraps data's dbBackups.* reads and backupCopyLag's copyLag (a database's off-site copy), so it comes after both.
  dbBackupCopy,
  // Wraps resilience's overview (a production database saved in one place), so it comes after it and dbBackupCopy.
  dbOnePlace,
];

export const HANDLERS: Record<string, DemoHandler> = Object.assign(
  {},
  ...MODULES.map((m) => m.handlers ?? {}),
);

export const SUBSCRIPTIONS: Record<string, DemoSubHandler> = Object.assign(
  {},
  ...MODULES.map((m) => m.subscriptions ?? {}),
);

export const SEEDS: Array<(store: DemoStore) => void> = MODULES.map((m) => m.seed).filter(
  (s): s is (store: DemoStore) => void => typeof s === 'function',
);
