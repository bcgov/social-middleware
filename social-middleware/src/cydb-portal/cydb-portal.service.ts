import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PinoLogger } from 'nestjs-pino';
import {
  DuplicateBcscContactError,
  isSafeSearchSpecValue,
  quoteSearchSpecValue,
  SiebelApiService,
  SiebelCaseContact,
  SiebelSRResponse,
} from '../siebel/siebel-api.service';
import { CydbPortalConfig, loadCydbPortalConfig } from './cydb-portal.config';

export interface PortalContact {
  contactId: string;
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  age: string;
  relationship: string;
  role: string;
  /** True when this is the Key Player on at least one of the listed cases */
  keyPlayer: boolean;
  cases: { id: string; caseNum: string }[];
  serviceRequests: { id: string; srNum: string }[];
}

export interface PortalAgreementAttachments {
  agreementId: string;
  ICMCYDBAgreementsAttachments: Record<string, unknown>[];
}

export interface PortalAttachmentFile {
  fileName: string;
  fileExt: string;
  content: Buffer;
}

const asText = (value: unknown): string =>
  typeof value === 'string' ? value : '';

const ROW_ID = /^[A-Za-z0-9-]{1,40}$/;
function assertRowId(name: string, value: string): void {
  if (!ROW_ID.test(value)) {
    throw new BadRequestException(`Invalid ${name}`);
  }
}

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
    for (const kind of ['sr', 'case', 'agreement', 'attachment'] as const) {
      const missing = this.missingSettings(kind);
      if (missing.length > 0) {
        this.logger.error(
          { missing },
          `CYDB portal ${kind} settings are not configured; no ${kind} records will be returned`,
        );
      }
    }
    if (this.eligibilityFilterMissingProgram()) {
      this.logger.error(
        { missing: ['CYDB_PORTAL_ELIGIBILITY_PROGRAM_NAME'] },
        'CYDB_PORTAL_FILTER_CONTACTS_BY_ELIGIBILITY is on but no program is configured; no contacts will be returned',
      );
    }
    if (!this.config.requirePortalAccess) {
      this.logger.warn(
        'CYDB_PORTAL_REQUIRE_PORTAL_ACCESS is false: Portal Access is not enforced',
      );
    }
  }

  async getServiceRequests(bcscId: string): Promise<SiebelSRResponse[]> {
    return this.getForContact(bcscId, this.missingSettings('sr'), (contactId) =>
      this.fetchServiceRequests(contactId),
    );
  }

  async getCases(bcscId: string): Promise<Record<string, unknown>[]> {
    return this.getForContact(
      bcscId,
      this.missingSettings('case'),
      (contactId) => this.fetchCases(contactId),
    );
  }

  /**
   * Contacts on the user's eligible cases and SRs, except the user. A case or
   * SR is eligible by the same rules as getCases and getServiceRequests, and
   * either kind may be unconfigured without affecting the other. When
   * CYDB_PORTAL_FILTER_CONTACTS_BY_ELIGIBILITY is on, only contacts with an
   * eligibility in the configured program are returned.
   */
  async getContacts(bcscId: string): Promise<PortalContact[]> {
    const caseMissing = this.missingSettings('case');
    const srMissing = this.missingSettings('sr');
    if (caseMissing.length > 0 && srMissing.length > 0) {
      return [];
    }
    if (this.eligibilityFilterMissingProgram()) {
      return [];
    }

    const userContactId = await this.resolveContactId(bcscId);
    if (!userContactId) {
      return [];
    }

    const [cases, serviceRequests] = await Promise.all([
      caseMissing.length > 0
        ? Promise.resolve([])
        : this.fetchCases(userContactId),
      srMissing.length > 0
        ? Promise.resolve([])
        : this.fetchServiceRequests(userContactId),
    ]);

    const contacts = new Map<string, PortalContact>();
    const add = (
      row: SiebelCaseContact,
      link: (contact: PortalContact) => void,
      isKeyPlayer: boolean,
    ) => {
      const id = row.Id;
      if (typeof id !== 'string' || !id || id === userContactId) return;
      let contact = contacts.get(id);
      if (!contact) {
        contact = {
          contactId: id,
          firstName: row['First Name'] ?? '',
          lastName: row['Last Name'] ?? '',
          dateOfBirth: row['Date of Birth'] ?? '',
          age: row.Age ?? '',
          relationship: row.Relationship ?? '',
          role: row.Role ?? '',
          keyPlayer: false,
          cases: [],
          serviceRequests: [],
        };
        contacts.set(id, contact);
      }
      contact.keyPlayer = contact.keyPlayer || isKeyPlayer;
      link(contact);
    };

    const caseContacts = await this.mapInBatches(cases, (record) =>
      this.siebelApiService.getActiveCaseContactsForPortal(String(record.Id)),
    );
    cases.forEach((record, index) => {
      const link = {
        id: String(record.Id),
        caseNum: asText(record['Case Num']),
      };
      for (const row of caseContacts[index]) {
        add(
          row,
          (contact) => contact.cases.push(link),
          !!row.Id && row.Id === record['Key Player Id'],
        );
      }
    });

    const srContacts = await this.mapInBatches(serviceRequests, (record) =>
      this.siebelApiService.getActiveServiceRequestContactsForPortal(
        String(record.Id),
      ),
    );
    serviceRequests.forEach((record, index) => {
      const link = {
        id: String(record.Id),
        srNum: asText(record['Service Request Number']),
      };
      for (const row of srContacts[index]) {
        add(row, (contact) => contact.serviceRequests.push(link), false);
      }
    });

    let results = [...contacts.values()];
    if (this.config.filterContactsByEligibility) {
      const flags = await this.mapInBatches(results, (contact) =>
        this.siebelApiService.hasProgramEligibility(
          contact.contactId,
          this.config.eligibilityProgramName,
        ),
      );
      results = results.filter((_, index) => flags[index]);
    }

    this.logger.info(
      {
        cases: cases.length,
        serviceRequests: serviceRequests.length,
        returned: results.length,
      },
      'Portal contact lookup complete',
    );
    return results;
  }

  /**
   * In-progress agreements that the user signs for the given contact. The
   * contact must be on one of the user's eligible cases or SRs (403
   * otherwise). Returns every agreement field for now.
   */
  async getAgreements(
    bcscId: string,
    contactId: string,
  ): Promise<Record<string, unknown>[]> {
    assertRowId('contactId', contactId);
    if (this.missingSettings('agreement').length > 0) {
      return [];
    }

    const userContactId = await this.verifyContactAccess(bcscId, contactId);
    const agreements = await this.fetchAgreements(
      userContactId,
      contactId,
      this.config.agreementStatusValue,
    );

    this.logger.info(
      { returned: agreements.length },
      'Portal agreement lookup complete',
    );
    return agreements.map(({ agreement }) => agreement);
  }

  /**
   * Attachment metadata for the contact, grouped per agreement, only where
   * both the agreement (that the user signs) and the attachment are complete.
   * Agreements without a complete attachment are left out.
   */
  async getAgreementAttachments(
    bcscId: string,
    contactId: string,
  ): Promise<PortalAgreementAttachments[]> {
    assertRowId('contactId', contactId);
    if (this.missingSettings('attachment').length > 0) {
      return [];
    }

    const userContactId = await this.verifyContactAccess(bcscId, contactId);
    const agreements = await this.fetchAgreements(
      userContactId,
      contactId,
      this.config.agreementCompleteStatusValue,
    );
    const attachments = await this.mapInBatches(
      agreements,
      ({ agreement, eligibilityId }) =>
        this.fetchCompleteAttachments(
          contactId,
          eligibilityId,
          String(agreement.Id),
        ),
    );

    const results = agreements
      .map(({ agreement }, index) => ({
        agreementId: String(agreement.Id),
        ICMCYDBAgreementsAttachments: attachments[index],
      }))
      .filter((group) => group.ICMCYDBAgreementsAttachments.length > 0);
    this.logger.info(
      { agreements: agreements.length, returned: results.length },
      'Portal agreement attachment lookup complete',
    );
    return results;
  }

  /**
   * The file of an attachment that getAgreementAttachments would list: the
   * agreement and the attachment must both be complete. Anything else,
   * including an attachment of another agreement, is a 404.
   */
  async getAgreementAttachmentFile(
    bcscId: string,
    contactId: string,
    agreementId: string,
    attachmentId: string,
  ): Promise<PortalAttachmentFile> {
    assertRowId('contactId', contactId);
    assertRowId('agreementId', agreementId);
    assertRowId('attachmentId', attachmentId);
    if (this.missingSettings('attachment').length > 0) {
      throw new NotFoundException('Attachment not found');
    }

    const userContactId = await this.verifyContactAccess(bcscId, contactId);
    const agreements = await this.fetchAgreements(
      userContactId,
      contactId,
      this.config.agreementCompleteStatusValue,
    );
    const found = agreements.find(
      ({ agreement }) => agreement.Id === agreementId,
    );
    if (!found) {
      throw new NotFoundException('Attachment not found');
    }

    const children = await this.fetchCompleteAttachments(
      contactId,
      found.eligibilityId,
      agreementId,
      attachmentId,
    );
    if (!children.some((child) => child.Id === attachmentId)) {
      throw new NotFoundException('Attachment not found');
    }

    const record =
      await this.siebelApiService.getAttachmentWithContent(attachmentId);
    const owner = asText(record?.['Contact Agreement Id']);
    if (!record || (owner && owner !== agreementId)) {
      throw new NotFoundException('Attachment not found');
    }

    const encoded = asText(record['Attachment Id']);
    if (/^https?:/i.test(encoded)) {
      throw new BadGatewayException(
        'ICM did not return the attachment content',
      );
    }
    const content = Buffer.from(encoded, 'base64');
    if (content.length === 0) {
      throw new NotFoundException('Attachment not found');
    }

    return {
      fileName: asText(record.FileName) || attachmentId,
      fileExt: asText(record.FileExt).toLowerCase(),
      content,
    };
  }

  /**
   * Returns the user's ICM contact id when the target contact is actively on
   * one of the user's eligible cases or, failing that, SRs; otherwise 403.
   */
  private async verifyContactAccess(
    bcscId: string,
    contactId: string,
  ): Promise<string> {
    const userContactId = await this.resolveContactId(bcscId);
    if (!userContactId) {
      throw new ForbiddenException();
    }

    if (this.missingSettings('case').length === 0) {
      const cases = await this.fetchCases(userContactId);
      const flags = await this.mapInBatches(cases, (record) =>
        this.siebelApiService.hasActiveCaseContactLink(
          String(record.Id),
          contactId,
        ),
      );
      if (flags.some(Boolean)) return userContactId;
    }

    if (this.missingSettings('sr').length === 0) {
      const serviceRequests = await this.fetchServiceRequests(userContactId);
      const flags = await this.mapInBatches(serviceRequests, (record) =>
        this.siebelApiService.hasActiveServiceRequestContactLink(
          String(record.Id),
          contactId,
        ),
      );
      if (flags.some(Boolean)) return userContactId;
    }

    this.logger.warn(
      'Portal agreement lookup: contact not on an eligible record',
    );
    throw new ForbiddenException();
  }

  /**
   * Attachments of an agreement in the configured status. The status is
   * checked here as well as in the SearchSpec, so a filter ICM does not
   * apply cannot expose another attachment.
   */
  private async fetchCompleteAttachments(
    contactId: string,
    eligibilityId: string,
    agreementId: string,
    attachmentId?: string,
  ): Promise<Record<string, unknown>[]> {
    const { attachmentStatusField, attachmentStatusValue } = this.config;
    const attachments = await this.siebelApiService.getAgreementAttachments(
      contactId,
      eligibilityId,
      agreementId,
      {
        ...(attachmentId !== undefined && { attachmentId }),
        statusField: attachmentStatusField,
        statusValue: attachmentStatusValue,
      },
    );
    return attachments.filter(
      (attachment) =>
        attachment[attachmentStatusField] === attachmentStatusValue,
    );
  }

  private async fetchAgreements(
    userContactId: string,
    contactId: string,
    statusValue: string,
  ): Promise<{ agreement: Record<string, unknown>; eligibilityId: string }[]> {
    const eligibilityIds =
      await this.siebelApiService.getEligibilityIdsForPortal(contactId);
    const perEligibility = await this.mapInBatches(
      eligibilityIds,
      (eligibilityId) =>
        this.siebelApiService.getAgreementsForPortal({
          contactId,
          eligibilityId,
          statusField: this.config.agreementStatusField,
          statusValue,
          signatoryField: this.config.agreementSignatoryField,
          signatoryContactId: userContactId,
        }),
    );
    return perEligibility.flatMap((agreements, index) =>
      agreements
        .filter(
          (agreement) =>
            typeof agreement.Id === 'string' &&
            agreement.Id &&
            agreement[this.config.agreementStatusField] === statusValue &&
            agreement[this.config.agreementSignatoryField] === userContactId,
        )
        .map((agreement) => ({
          agreement,
          eligibilityId: eligibilityIds[index],
        })),
    );
  }

  private async fetchServiceRequests(
    contactId: string,
  ): Promise<SiebelSRResponse[]> {
    return this.filterActiveSignatory(
      'service request',
      await this.siebelApiService.getServiceRequestsForPortal({
        contactId,
        srType: this.config.srType,
        srSubType: this.config.srSubType,
        activeStatuses: this.config.srActiveStatuses,
      }),
      (id) =>
        this.siebelApiService.hasActiveServiceRequestContact(
          id,
          contactId,
          this.config.role,
        ),
    );
  }

  private async fetchCases(
    contactId: string,
  ): Promise<Record<string, unknown>[]> {
    return this.filterActiveSignatory(
      'case',
      await this.siebelApiService.getCasesForPortal({
        contactId,
        caseType: this.config.caseType,
        caseSubType: this.config.caseSubType,
        activeStatuses: this.config.caseActiveStatuses,
      }),
      (id) =>
        this.siebelApiService.hasActiveCaseContact(
          id,
          contactId,
          this.config.role,
        ),
    );
  }

  private async getForContact<T>(
    bcscId: string,
    missing: string[],
    fetchEligible: (contactId: string) => Promise<T[]>,
  ): Promise<T[]> {
    if (missing.length > 0) {
      return [];
    }
    const contactId = await this.resolveContactId(bcscId);
    return contactId ? fetchEligible(contactId) : [];
  }

  private async resolveContactId(bcscId: string): Promise<string | undefined> {
    if (!bcscId || !isSafeSearchSpecValue(bcscId)) {
      this.logger.warn('Portal lookup skipped: unusable BCSC ID');
      return undefined;
    }

    const contactId = await this.findContactId(bcscId);
    if (!contactId) {
      this.logger.info('Portal lookup: no eligible ICM contact for BCSC ID');
    }
    return contactId;
  }

  private async filterActiveSignatory<T extends { Id?: unknown }>(
    label: string,
    candidates: T[],
    isActiveSignatory: (id: string) => Promise<boolean>,
  ): Promise<T[]> {
    const flags = await this.mapInBatches(candidates, (record) =>
      typeof record.Id === 'string' && record.Id
        ? isActiveSignatory(record.Id)
        : Promise.resolve(false),
    );
    const results = candidates.filter((_, index) => flags[index]);

    this.logger.info(
      { candidates: candidates.length, returned: results.length },
      `Portal ${label} lookup complete`,
    );
    return results;
  }

  /** Runs fn over the items, at most config.concurrency at a time, keeping order */
  private async mapInBatches<T, R>(
    items: T[],
    fn: (item: T) => Promise<R>,
  ): Promise<R[]> {
    const results: R[] = [];
    for (let i = 0; i < items.length; i += this.config.concurrency) {
      const batch = items.slice(i, i + this.config.concurrency);
      results.push(...(await Promise.all(batch.map(fn))));
    }
    return results;
  }

  private eligibilityFilterMissingProgram(): boolean {
    return (
      this.config.filterContactsByEligibility &&
      !this.config.eligibilityProgramName
    );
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
  private missingSettings(
    kind: 'sr' | 'case' | 'agreement' | 'attachment',
  ): string[] {
    const { config } = this;
    if (kind === 'agreement' || kind === 'attachment') {
      const own: [string, boolean][] = [
        ['CYDB_PORTAL_AGREEMENT_STATUS_FIELD', !config.agreementStatusField],
        [
          'CYDB_PORTAL_AGREEMENT_SIGNATORY_FIELD',
          !config.agreementSignatoryField,
        ],
        ...(kind === 'agreement'
          ? ([
              [
                'CYDB_PORTAL_AGREEMENT_STATUS_VALUE',
                !config.agreementStatusValue,
              ],
            ] as [string, boolean][])
          : ([
              [
                'CYDB_PORTAL_AGREEMENT_COMPLETE_STATUS_VALUE',
                !config.agreementCompleteStatusValue,
              ],
              [
                'CYDB_PORTAL_ATTACHMENT_STATUS_FIELD',
                !config.attachmentStatusField,
              ],
              [
                'CYDB_PORTAL_ATTACHMENT_STATUS_VALUE',
                !config.attachmentStatusValue,
              ],
            ] as [string, boolean][])),
      ];
      const missing = own
        .filter(([, isMissing]) => isMissing)
        .map(([key]) => key);
      // Access to a contact is verified through cases or SRs; one must be usable
      const caseMissing = this.missingSettings('case');
      const srMissing = this.missingSettings('sr');
      return caseMissing.length > 0 && srMissing.length > 0
        ? [...missing, ...caseMissing]
        : missing;
    }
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
