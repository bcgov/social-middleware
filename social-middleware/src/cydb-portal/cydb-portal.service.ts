import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PinoLogger } from 'nestjs-pino';
import {
  DuplicateBcscContactError,
  isSafeSearchSpecValue,
  quoteSearchSpecValue,
  SiebelApiService,
  SiebelSRResponse,
} from '../siebel/siebel-api.service';
import { CydbPortalConfig, loadCydbPortalConfig } from './cydb-portal.config';

/**
 * Service requests and cases a portal user may see: active records of the
 * configured type reached from their ICM contact (matched by BCSC DID), where
 * they hold the configured role with no past end date, and (when enabled)
 * their contact has Portal Access.
 * All of these rules are applied in the Siebel SearchSpecs.
 */
@Injectable()
export class CydbPortalService {
  private readonly config: CydbPortalConfig;

  constructor(
    configService: ConfigService,
    private readonly siebelApiService: SiebelApiService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CydbPortalService.name);
    this.config = loadCydbPortalConfig(configService);
    for (const kind of ['sr', 'case'] as const) {
      const missing = this.missingSettings(kind);
      if (missing.length > 0) {
        this.logger.error(
          { missing },
          `CYDB portal ${kind} settings are not configured; no ${kind} records will be returned`,
        );
      }
    }
    if (!this.config.requirePortalAccess) {
      this.logger.warn(
        'CYDB_PORTAL_REQUIRE_PORTAL_ACCESS is false: Portal Access is not enforced',
      );
    }
  }

  async getServiceRequests(bcscId: string): Promise<SiebelSRResponse[]> {
    return this.getForContact(
      bcscId,
      'service request',
      this.missingSettings('sr'),
      (contactId) =>
        this.siebelApiService.getServiceRequestsForPortal({
          contactId,
          srType: this.config.srType,
          srSubType: this.config.srSubType,
          activeStatuses: this.config.srActiveStatuses,
        }),
      (id, contactId) =>
        this.siebelApiService.hasActiveServiceRequestContact(
          id,
          contactId,
          this.config.role,
        ),
    );
  }

  async getCases(bcscId: string): Promise<Record<string, unknown>[]> {
    return this.getForContact(
      bcscId,
      'case',
      this.missingSettings('case'),
      (contactId) =>
        this.siebelApiService.getCasesForPortal({
          contactId,
          caseType: this.config.caseType,
          caseSubType: this.config.caseSubType,
          activeStatuses: this.config.caseActiveStatuses,
        }),
      (id, contactId) =>
        this.siebelApiService.hasActiveCaseContact(
          id,
          contactId,
          this.config.role,
        ),
    );
  }

  private async getForContact<T extends { Id?: unknown }>(
    bcscId: string,
    label: string,
    missing: string[],
    fetchCandidates: (contactId: string) => Promise<T[]>,
    isActiveSignatory: (id: string, contactId: string) => Promise<boolean>,
  ): Promise<T[]> {
    if (missing.length > 0) {
      return [];
    }
    if (!bcscId || !isSafeSearchSpecValue(bcscId)) {
      this.logger.warn('Portal lookup skipped: unusable BCSC ID');
      return [];
    }

    const contactId = await this.findContactId(bcscId);
    if (!contactId) {
      this.logger.info('Portal lookup: no eligible ICM contact for BCSC ID');
      return [];
    }

    const candidates = await fetchCandidates(contactId);
    const results: T[] = [];
    for (let i = 0; i < candidates.length; i += this.config.concurrency) {
      const batch = candidates.slice(i, i + this.config.concurrency);
      const flags = await Promise.all(
        batch.map(async (record) =>
          typeof record.Id === 'string' && record.Id
            ? await isActiveSignatory(record.Id, contactId)
            : false,
        ),
      );
      batch.forEach((record, index) => flags[index] && results.push(record));
    }

    this.logger.info(
      { candidates: candidates.length, returned: results.length },
      `Portal ${label} lookup complete`,
    );
    return results;
  }

  private async findContactId(bcscId: string): Promise<string | undefined> {
    const portalAccess = this.config.requirePortalAccess
      ? `[${this.config.portalAccessField}]=${quoteSearchSpecValue(this.config.portalAccessValue)}`
      : undefined;
    try {
      const contact = await this.siebelApiService.getContactByBcscId(
        bcscId,
        portalAccess,
      );
      return contact?.Id || undefined;
    } catch (error) {
      if (error instanceof DuplicateBcscContactError) {
        this.logger.error({ error }, 'Portal lookup: duplicate ICM contacts');
        return undefined;
      }
      throw error;
    }
  }

  // No Siebel names or values are defaulted in code. Anything unset denies access.
  private missingSettings(kind: 'sr' | 'case'): string[] {
    const { config } = this;
    const required: [string, boolean][] =
      kind === 'sr'
        ? [
            ['CYDB_PORTAL_SR_TYPE', !config.srType],
            [
              'CYDB_PORTAL_SR_ACTIVE_STATUSES',
              config.srActiveStatuses.length === 0,
            ],
          ]
        : [
            ['CYDB_PORTAL_CASE_TYPE', !config.caseType],
            [
              'CYDB_PORTAL_CASE_ACTIVE_STATUSES',
              config.caseActiveStatuses.length === 0,
            ],
          ];
    required.push(
      ['CYDB_PORTAL_ROLE', !config.role],
      [
        'CYDB_PORTAL_ACCESS_FIELD',
        config.requirePortalAccess && !config.portalAccessField,
      ],
      [
        'CYDB_PORTAL_ACCESS_VALUE',
        config.requirePortalAccess && !config.portalAccessValue,
      ],
    );
    return required.filter(([, isMissing]) => isMissing).map(([key]) => key);
  }
}
