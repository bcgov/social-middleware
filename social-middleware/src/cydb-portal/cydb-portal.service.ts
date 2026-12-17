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
 * Service requests a portal user may see: active SRs of the configured type
 * reached from their ICM contact (matched by BCSC DID), where they are an
 * Agreement Signatory with no past end date, and (when enabled) their contact
 * has Portal Access.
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
    const missing = this.missingSettings();
    if (missing.length > 0) {
      this.logger.error(
        { missing },
        'CYDB portal settings are not configured; no records will be returned',
      );
    }
    if (!this.config.requirePortalAccess) {
      this.logger.warn(
        'CYDB_PORTAL_REQUIRE_PORTAL_ACCESS is false: Portal Access is not enforced',
      );
    }
  }

  async getServiceRequests(bcscId: string): Promise<SiebelSRResponse[]> {
    if (this.missingSettings().length > 0) {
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

    const candidates = await this.siebelApiService.getServiceRequestsForPortal({
      contactId,
      srType: this.config.srType,
      srSubType: this.config.srSubType,
      activeStatuses: this.config.srActiveStatuses,
    });

    const results: SiebelSRResponse[] = [];
    for (let i = 0; i < candidates.length; i += this.config.concurrency) {
      const batch = candidates.slice(i, i + this.config.concurrency);
      const flags = await Promise.all(
        batch.map(async (sr) =>
          sr.Id
            ? await this.siebelApiService.hasActiveServiceRequestContact(
                sr.Id,
                contactId,
                this.config.role,
              )
            : false,
        ),
      );
      batch.forEach((sr, index) => flags[index] && results.push(sr));
    }

    this.logger.info(
      { candidates: candidates.length, returned: results.length },
      'Portal service request lookup complete',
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
  private missingSettings(): string[] {
    const { config } = this;
    const required: [string, boolean][] = [
      ['CYDB_PORTAL_SR_TYPE', !config.srType],
      ['CYDB_PORTAL_SR_ACTIVE_STATUSES', config.srActiveStatuses.length === 0],
      ['CYDB_PORTAL_ROLE', !config.role],
      [
        'CYDB_PORTAL_ACCESS_FIELD',
        config.requirePortalAccess && !config.portalAccessField,
      ],
      [
        'CYDB_PORTAL_ACCESS_VALUE',
        config.requirePortalAccess && !config.portalAccessValue,
      ],
    ];
    return required.filter(([, isMissing]) => isMissing).map(([key]) => key);
  }
}
