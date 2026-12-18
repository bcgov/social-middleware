import { ConfigService } from '@nestjs/config';

export interface CydbPortalConfig {
  srType: string;
  srSubType?: string;
  srActiveStatuses: string[];
  caseType: string;
  caseSubType?: string;
  caseActiveStatuses: string[];
  role: string;
  agreementStatusField: string;
  agreementStatusValue: string;
  agreementSignatoryField: string;
  agreementCompleteStatusValue: string;
  attachmentStatusField: string;
  attachmentStatusValue: string;
  requirePortalAccess: boolean;
  portalAccessField: string;
  portalAccessValue: string;
  filterContactsByEligibility: boolean;
  eligibilityProgramName: string;
  concurrency: number;
  cacheTtlMs: number;
}

function list(raw: string): string[] {
  return raw
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

export function loadCydbPortalConfig(
  configService: ConfigService,
): CydbPortalConfig {
  const get = (key: string, fallback: string): string =>
    configService.get<string>(key)?.trim() || fallback;

  const concurrency = Number(get('CYDB_PORTAL_CONCURRENCY', '5'));
  const cacheTtlMs = Number(get('CYDB_PORTAL_CACHE_TTL_MS', '300000'));

  return {
    srType: get('CYDB_PORTAL_SR_TYPE', ''),
    srSubType: get('CYDB_PORTAL_SR_SUB_TYPE', '') || undefined,
    srActiveStatuses: list(get('CYDB_PORTAL_SR_ACTIVE_STATUSES', '')),
    caseType: get('CYDB_PORTAL_CASE_TYPE', ''),
    caseSubType: get('CYDB_PORTAL_CASE_SUB_TYPE', '') || undefined,
    caseActiveStatuses: list(get('CYDB_PORTAL_CASE_ACTIVE_STATUSES', '')),
    role: get('CYDB_PORTAL_ROLE', ''),
    agreementStatusField: get('CYDB_PORTAL_AGREEMENT_STATUS_FIELD', ''),
    agreementStatusValue: get('CYDB_PORTAL_AGREEMENT_STATUS_VALUE', ''),
    agreementSignatoryField: get('CYDB_PORTAL_AGREEMENT_SIGNATORY_FIELD', ''),
    agreementCompleteStatusValue: get(
      'CYDB_PORTAL_AGREEMENT_COMPLETE_STATUS_VALUE',
      '',
    ),
    attachmentStatusField: get('CYDB_PORTAL_ATTACHMENT_STATUS_FIELD', ''),
    attachmentStatusValue: get('CYDB_PORTAL_ATTACHMENT_STATUS_VALUE', ''),
    // Only an explicit "false" disables the check, so a typo fails closed
    requirePortalAccess:
      get('CYDB_PORTAL_REQUIRE_PORTAL_ACCESS', 'true').toLowerCase() !==
      'false',
    portalAccessField: get('CYDB_PORTAL_ACCESS_FIELD', ''),
    portalAccessValue: get('CYDB_PORTAL_ACCESS_VALUE', ''),
    // Only an explicit "true" turns the filter on
    filterContactsByEligibility:
      get(
        'CYDB_PORTAL_FILTER_CONTACTS_BY_ELIGIBILITY',
        'false',
      ).toLowerCase() === 'true',
    eligibilityProgramName: get('CYDB_PORTAL_ELIGIBILITY_PROGRAM_NAME', ''),
    concurrency:
      Number.isInteger(concurrency) && concurrency > 0 ? concurrency : 5,
    // 0 turns the cache off; anything invalid falls back to 5 minutes
    cacheTtlMs:
      Number.isInteger(cacheTtlMs) && cacheTtlMs >= 0 ? cacheTtlMs : 300000,
  };
}
