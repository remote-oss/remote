/**
 * @fileoverview lib-product: the running editor's product profile, and where its server archive comes from.
 */

export {
  BASE_PLACEHOLDERS,
  type Expansion,
  expand,
  type PlaceholderValues,
} from './expand.ts';
export {
  classifyLicence,
  type LicenceFacts,
  licenceTermsUrl,
} from './licence.ts';
export {
  type OverridePolicy,
  OVERRIDE_POLICIES,
  type SettingsLayer,
} from './policies.ts';
export {
  ACTIVE_LICENCE_RULES,
  allowedRedirectHosts,
  clientArchiveFileName,
  type LicenceRuleName,
  REFERENCE_LAYOUT_APPLICATION_NAMES,
  keepsReferenceLayout,
  MANUAL_BOOTSTRAP_ARCHIVE,
  REFERENCE_UPDATE_HOST,
  referenceServerArchiveName,
  volumeServerFolder,
} from './product-table.ts';
export {
  type ProductProfile,
  type ProfileReading,
  profileOf,
  readProfile,
  serverDataFolderNameOrDefault,
} from './profile.ts';
export {
  cliRedirectRule,
  type RedirectRule,
  redirectAllows,
  type RedirectSetting,
  type UserRedirectHosts,
  userRedirectHosts,
} from './redirect-rule.ts';
export {type ResolutionStep} from './resolution-step.ts';
export {
  type ArchiveResolution,
  type HostPlatform,
  type OverrideValue,
  resolveServerArchive,
  type SkippedSource,
  type TemplateProblem,
} from './resolve.ts';
