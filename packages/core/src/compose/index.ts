/**
 * `@swarmy/core/compose` — the canonical, browser-safe service model and the
 * two-way translation layer: compose object <-> ServiceModel <-> wire
 * ServiceSpec. All PURE (no `node:*`, no I/O); YAML string <-> object happens in
 * the caller (the controller has the `yaml` lib).
 *
 * See plans/epic-stack-gui-builder.md.
 */
export {
  ServiceModel,
  ModelPort,
  ModelMount,
  ModelRestartPolicy,
  ModelPlacement,
  ModelHealthcheck,
  ModelResourceSpec,
  ModelResources,
  ModelConfigSecretRef,
  ModelUlimit,
  ModelLogging,
  type ServiceModelOut,
} from './model';
export {
  composeToModels,
  type ComposeFile,
  type FromComposeResult,
} from './from-compose';
export {
  modelsToCompose,
  modelToComposeService,
  composeHealthcheck,
  nsToDuration,
  type ComposeFileOut,
  type ComposeHealthcheckOut,
  type ComposeServiceOut,
} from './to-compose';
export {
  modelToServiceSpec,
  type ServiceSpecLike,
  type ServiceSpecPlacement,
  type ServiceSpecHealthcheck,
  type ServiceSpecResources,
  type ServiceSpecResourceBucket,
  type ServiceSpecConfigSecretRef,
} from './to-spec';
export {
  type TranslationWarning,
  type WarningLevel,
  SWARM_INCOMPATIBLE_KEYS,
} from './warnings';
export { validateModel } from './validate';
export { buildContextRepo, needsBuildWords, servicesNeedingBuild, type NeedsBuild } from './needs-build';
export {
  interpolateCompose,
  interpolateString,
  escapeInterpolation,
  ComposeInterpolationError,
  type ComposeVariables,
  type InterpolateResult,
} from './interpolate';
export {
  composeToStack,
  ComposeStackError,
  STACK_NAMESPACE_LABEL,
  DEFAULT_NETWORK_KEY,
  type StackPlan,
  type StackNetworkDecl,
  type ComposeToStackOptions,
} from './to-stack';
