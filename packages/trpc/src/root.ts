import { router } from './trpc';
import { orgRouter } from './routers/org';
import { nodesRouter } from './routers/nodes';
import { servicesRouter } from './routers/services';
import { stacksRouter } from './routers/stacks';
import { estateRouter } from './routers/estate';
import { ingressRouter } from './routers/ingress';
import { appAccessRouter } from './routers/appAccess';
import { backupsRouter } from './routers/backups';
import { dbBackupRouter } from './routers/dbBackup';
import { observabilityRouter } from './routers/observability';
import { errorsRouter } from './routers/errors';
import { meshRouter } from './routers/mesh';
import { imagesRouter } from './routers/images';
import { authConfigRouter } from './routers/authConfig';
import { policiesRouter } from './routers/policies';
import { terminalRouter } from './routers/terminal';
import { cicdRouter } from './routers/cicd';
import { deploysRouter } from './routers/deploys';
import { gitConnectionsRouter } from './routers/gitConnections';
import { appsRouter } from './routers/apps';
import { herokuImportRouter } from './routers/herokuImport';
import { geodnsRouter } from './routers/geodns';
import { apiKeysRouter } from './routers/apiKeys';
import { controllerBackupRouter } from './routers/controllerBackup';
import { controllerStoreRouter } from './routers/controllerStore';
import { swarmKvRouter } from './routers/swarmKv';
import { storageRouter } from './routers/storage';
import { platformRouter } from './routers/platform';
import { decommissionRouter } from './routers/decommission';
import { disksRouter } from './routers/disks';
import { backupSchedulesRouter } from './routers/backupSchedules';
import { ssoRouter } from './routers/sso';
import { securityRouter } from './routers/security';
import { membersRouter } from './routers/members';
import { inviteLinksRouter } from './routers/inviteLinks';
import { oauthRouter } from './routers/oauth';
import { webhooksOutRouter } from './routers/webhooksOut';
import { inventoryRouter } from './routers/inventory';
import { regionRouter } from './routers/region';
import { managedDbRouter } from './routers/manageddb';
// ── platform buildout spine (see plans/platform-buildout-manifest.md) ──
import { managedCacheRouter } from './routers/cache';
import { objectStorageRouter } from './routers/buckets';
import { queuesRouter } from './routers/queues';
import { jobsRouter } from './routers/jobs';
import { inboundWebhooksRouter } from './routers/inboundWebhooks';
import { alertsRouter } from './routers/alerts';
import { incidentsRouter } from './routers/incidents';
import { statusPagesRouter } from './routers/statusPages';
import { releasesRouter } from './routers/releases';
import { diagnosisRouter } from './routers/diagnosis';
import { registryPolicyRouter } from './routers/registryPolicy';
import { registryCredentialsRouter } from './routers/registryCredentials';
import { secretsMgrRouter } from './routers/secretsMgr';
import { configsMgrRouter } from './routers/configsMgr';
import { exposureRouter } from './routers/exposure';
import { guardrailsRouter } from './routers/guardrails';
import { auditLogRouter } from './routers/auditLog';
import { costRouter } from './routers/cost';
import { trafficRouter } from './routers/traffic';
import { resilienceRouter } from './routers/resilience';
import { swarmRouter } from './routers/swarm';
import { blueprintsRouter } from './routers/blueprints';
import { managedSearchRouter } from './routers/search';
import { vectorStoreRouter } from './routers/vector';
import { aiGatewayRouter } from './routers/ai';
import { studioRouter } from './routers/studio';
import { emailRouter } from './routers/email';
import { rumRouter } from './routers/rum';

export const appRouter = router({
  org: orgRouter,
  inventory: inventoryRouter,
  region: regionRouter,
  db: managedDbRouter,
  nodes: nodesRouter,
  decommission: decommissionRouter,
  disks: disksRouter,
  services: servicesRouter,
  stacks: stacksRouter,
  estate: estateRouter,
  ingress: ingressRouter,
  appAccess: appAccessRouter,
  backups: backupsRouter,
  dbBackups: dbBackupRouter,
  observability: observabilityRouter,
  rum: rumRouter,
  errors: errorsRouter,
  mesh: meshRouter,
  images: imagesRouter,
  authConfig: authConfigRouter,
  policies: policiesRouter,
  terminal: terminalRouter,
  cicd: cicdRouter,
  deploys: deploysRouter,
  gitConnections: gitConnectionsRouter,
  apps: appsRouter,
  herokuImport: herokuImportRouter,
  geodns: geodnsRouter,
  apiKeys: apiKeysRouter,
  controllerBackup: controllerBackupRouter,
  controllerStore: controllerStoreRouter,
  swarmKv: swarmKvRouter,
  storage: storageRouter,
  platform: platformRouter,
  backupSchedules: backupSchedulesRouter,
  sso: ssoRouter,
  security: securityRouter,
  members: membersRouter,
  inviteLinks: inviteLinksRouter,
  oauth: oauthRouter,
  webhooksOut: webhooksOutRouter,
  // ── platform buildout spine (see plans/platform-buildout-manifest.md) ──
  cache: managedCacheRouter,
  buckets: objectStorageRouter,
  queues: queuesRouter,
  jobs: jobsRouter,
  inboundWebhooks: inboundWebhooksRouter,
  alerts: alertsRouter,
  incidents: incidentsRouter,
  statusPages: statusPagesRouter,
  releases: releasesRouter,
  diagnosis: diagnosisRouter,
  registryPolicy: registryPolicyRouter,
  registryCredentials: registryCredentialsRouter,
  secrets: secretsMgrRouter,
  configs: configsMgrRouter,
  exposure: exposureRouter,
  guardrails: guardrailsRouter,
  audit: auditLogRouter,
  cost: costRouter,
  traffic: trafficRouter,
  resilience: resilienceRouter,
  swarm: swarmRouter,
  blueprints: blueprintsRouter,
  search: managedSearchRouter,
  vector: vectorStoreRouter,
  ai: aiGatewayRouter,
  studio: studioRouter,
  email: emailRouter,
});

export type AppRouter = typeof appRouter;
