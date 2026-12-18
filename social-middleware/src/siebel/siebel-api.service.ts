import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AxiosError } from 'axios';
import { PinoLogger } from 'nestjs-pino';
import { firstValueFrom } from 'rxjs';
import { formatDateForSiebel } from '../common/utils/date.util';
import {
  CaregiverTypeItem,
  CaregiverTypesResponse,
  IcmContactDetail,
} from './dto/caregiver-type-response.dto';
import { IcmCaregiverType } from './enums/icm-caregiver-type.enum';
import { SiebelAuthService } from './siebel-auth.service';

interface SiebelContactResponse {
  Id?: string;
  Link?: unknown[];
  items?: unknown[];
  [key: string]: unknown;
}

export interface SiebelSRResponse {
  Id?: string;
  'ICM BCSC DID'?: string;
  'ICM Stage'?: string;
  'Primary Contact Id'?: string;
  Resolution?: string;
  [key: string]: unknown;
}

export interface CreateNotificationData {
  serviceRequestNumber?: string;
  caseNumber?: string;
  owner?: string; // SR Assigned to Id
  description?: string; // custom notification description
  assignedTo?: string;
}

export interface SiebelSRsResponse {
  items: SiebelSRResponse[];
  [key: string]: unknown;
}

export interface SiebelSRDetail {
  Id?: string;
  'Service Request Number'?: string;
  'Assigned To Id'?: string;
  'Assigned To'?: string;
  Status?: string;
  'ICM Stage'?: string;
  Resolution?: string;
  'Service Office'?: string;
  'Service Office Id'?: string;
  [key: string]: unknown;
}

export interface SiebelResourceCase {
  Id: string;
  Status: string;
  'Case Num': string;
  'Assigned To': string;
  'Assigned To Id'?: string;
  'Created Date': string;
  'Reopened Date': string;
  'Office Name'?: string;
  'Case Sub Type'?: string;
  [key: string]: unknown;
}

export interface SiebelCaseContact {
  Id?: string;
  Relationship?: string;
  Role?: string;
  'First Name'?: string;
  'Last Name'?: string;
  'End Date'?: string;
  'Date of Birth'?: string;
  Age?: string;
  'Person ID ICM'?: string;
  [key: string]: unknown;
}

export interface SiebelPortalSRQuery {
  contactId: string;
  srType: string;
  srSubType?: string;
  activeStatuses: string[];
}

export interface SiebelPortalAgreementQuery {
  contactId: string;
  eligibilityId: string;
  statusField: string;
  statusValue: string;
  signatoryField: string;
  signatoryContactId: string;
}

export interface SiebelPortalCaseQuery {
  contactId: string;
  caseType: string;
  caseSubType?: string;
  activeStatuses: string[];
}

const PORTAL_SR_PAGE_SIZE = 100;
const SAFE_SEARCH_SPEC_VALUE = /^[^'"\\]+$/;

/** True when the value can be embedded in a single-quoted SearchSpec literal */
export function isSafeSearchSpecValue(value: string): boolean {
  return SAFE_SEARCH_SPEC_VALUE.test(value);
}

/** Wraps a value in single quotes for a SearchSpec; throws on unsafe characters */
export function quoteSearchSpecValue(value: string): string {
  if (!isSafeSearchSpecValue(value)) {
    throw new Error('Unsafe value for Siebel SearchSpec');
  }
  return `'${value}'`;
}

const SAFE_FIELD_NAME = /^[A-Za-z0-9 _\-./]+$/;

/** Wraps an ICM field name in brackets for a SearchSpec; throws on unsafe characters */
export function quoteSearchSpecField(name: string): string {
  if (!SAFE_FIELD_NAME.test(name)) {
    throw new Error('Unsafe field name for Siebel SearchSpec');
  }
  return `[${name}]`;
}

/** SearchSpec clause for links with no end date or one after today */
function activeEndDateClause(now: Date): string {
  const tomorrow = formatDateForSiebel(
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1),
  );
  return `([End Date] IS NULL OR [End Date]>=${quoteSearchSpecValue(tomorrow)})`;
}

function toArray<T>(items: T | T[] | undefined): T[] {
  if (items === undefined || items === null) return [];
  return Array.isArray(items) ? items : [items];
}

export class SiebelApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'SiebelApiError';
  }
}

export class DuplicateBcscContactError extends Error {
  constructor(
    public readonly bcscId: string,
    public readonly contactIds: string[],
  ) {
    super(`Duplicate ICM contacts for BCSC ID: ${bcscId}`);
  }
}

@Injectable()
export class SiebelApiService {
  private readonly baseUrl: string;
  private readonly trustedUsername: string;

  //private readonly logger = new Logger(SiebelApiService.name);

  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
    private readonly siebelAuthService: SiebelAuthService,
    private readonly logger: PinoLogger,
  ) {
    this.baseUrl = this.configService.get<string>('SIEBEL_APS_BASE_URL')!;
    this.trustedUsername = this.configService.get<string>(
      'SIEBEL_TRUSTED_USERNAME',
    )!;
    this.logger.setContext(SiebelApiService.name);
  }

  private async getHeaders(
    trustedUsernameOverride?: string,
  ): Promise<Record<string, string>> {
    const accessToken = await this.siebelAuthService.getAccessToken();

    return {
      Authorization: `Bearer ${accessToken}`,
      'X-ICM-TrustedUsername': trustedUsernameOverride ?? this.trustedUsername,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Accept-Encoding': 'identity',
    };
  }

  async getCaseContacts(caseId: string): Promise<SiebelCaseContact[]> {
    const endpoint = `/Cases/Case/${caseId}/Contact`;
    const params = {
      ViewMode: 'Organization',
      fields:
        'Id,Relationship,Last Name,First Name,End Date,Date of Birth,Age,Person ID ICM',
    };

    try {
      const result = await this.get<{
        items?: SiebelCaseContact | SiebelCaseContact[];
        Id?: string;
        [key: string]: unknown;
      }>(endpoint, params);

      if (result.items) {
        return Array.isArray(result.items) ? result.items : [result.items];
      }

      if (result.Id) {
        return [result];
      }

      return [];
    } catch (error) {
      if (error instanceof SiebelApiError && error.status === 404) {
        return [];
      }
      throw error;
    }
  }

  async getServiceRequests(query: Record<string, any>) {
    const endpoint = '/ServiceRequest/ServiceRequest';
    return await this.get(endpoint, query);
  }

  async getContactByBcscId(
    bcscId: string,
    additionalSearchSpec?: string,
  ): Promise<SiebelContactResponse | null> {
    const endpoint = '/ICMContact/ICMContact';

    const params = {
      SearchSpec: `([ICM BCSC DID] = '${bcscId}'${additionalSearchSpec ? ` AND ${additionalSearchSpec}` : ''} )`,
      fields: 'Id',
      ChildLinks: 'None',
    };
    this.logger.debug({ bcscId }, 'Searching for contact with BCSC ID');

    try {
      const result = await this.get<SiebelContactResponse>(endpoint, params);

      if (result.items) {
        const items = Array.isArray(result.items)
          ? result.items
          : [result.items];

        if (items.length > 1) {
          const ids = items
            .map((i) => (i as { Id?: string }).Id)
            .filter((id): id is string => !!id);
          this.logger.error(
            { bcscId, count: items.length, contactIds: ids },
            'Multiple contacts found for BCSC ID - ICM BCSC DID should be unique',
          );
          throw new DuplicateBcscContactError(bcscId, ids);
        }

        if (items.length === 0) {
          this.logger.info({ bcscId }, 'No contact found for BCSC DID');
          return null;
        }

        this.logger.info({ bcscId }, 'Contact found for BCSC ID');
        return items[0] as SiebelContactResponse;
      }

      if (!result.Id) {
        this.logger.info({ bcscId }, 'No contact found for BCSC ID');
        return null;
      }

      this.logger.info({ bcscId }, 'Contact found for BCSC ID');
      return result;
    } catch (error) {
      // if they've never logged in before, we don't expect to find a value
      if (error instanceof SiebelApiError && error.status === 404) {
        this.logger.info({ bcscId }, 'No contact found for BCSC ID');
        return null;
      }
      this.logger.error(
        { error, bcscId },
        'Failed to search for contact by BCSC ID',
      );
      throw error;
    }
  }

  async getServiceRequestsByBcscId(bcscId: string): Promise<SiebelSRsResponse> {
    const endpoint = '/ServiceRequest/ServiceRequest';

    const params = {
      searchspec: `[ICM BCSC DID]='${bcscId}' AND [SR Type]='Caregiver Application'`,
      fields: 'Id, ICM Stage, Resolution, SR Sub Type',
      ViewMode: 'Organization',
      ChildLinks: 'None',
      PageSize: 100,
    };

    const rawResponse = await this.get<{
      items?: SiebelSRResponse | SiebelSRResponse[];
      [key: string]: unknown;
    }>(endpoint, params);

    // Normalize items to always be an array
    const items: SiebelSRResponse[] = rawResponse?.items
      ? Array.isArray(rawResponse.items)
        ? rawResponse.items
        : [rawResponse.items]
      : [];

    return {
      ...rawResponse,
      items,
    };
  }

  /**
   * Service requests linked to an ICM contact, reached through the contact
   * (/ICMContact/ICMContact/{id}/ServiceRequest), restricted to one SR type
   * and the given active statuses. Returns every SR field. Pages through all
   * results.
   */
  async getServiceRequestsForPortal(
    query: SiebelPortalSRQuery,
  ): Promise<SiebelSRResponse[]> {
    return this.getPortalRecordsForContact(
      query.contactId,
      'ServiceRequest',
      'SR Type',
      'SR Sub Type',
      query.srType,
      query.srSubType,
      query.activeStatuses,
    );
  }

  /**
   * Cases linked to an ICM contact (/ICMContact/ICMContact/{id}/Case),
   * restricted to one case type and the given active statuses. Returns every
   * case field. Pages through all results.
   */
  async getCasesForPortal(
    query: SiebelPortalCaseQuery,
  ): Promise<Record<string, unknown>[]> {
    return this.getPortalRecordsForContact(
      query.contactId,
      'Case',
      'Type',
      'Case Sub Type',
      query.caseType,
      query.caseSubType,
      query.activeStatuses,
    );
  }

  private async getPortalRecordsForContact(
    contactId: string,
    relation: 'ServiceRequest' | 'Case',
    typeField: string,
    subTypeField: string,
    type: string,
    subType: string | undefined,
    activeStatuses: string[],
  ): Promise<SiebelSRResponse[]> {
    const endpoint = `/ICMContact/ICMContact/${encodeURIComponent(contactId)}/${relation}`;
    const clauses = [`[${typeField}]=${quoteSearchSpecValue(type)}`];
    if (subType) {
      clauses.push(`[${subTypeField}]=${quoteSearchSpecValue(subType)}`);
    }
    if (activeStatuses.length > 0) {
      const statuses = activeStatuses
        .map((status) => `[Status]=${quoteSearchSpecValue(status)}`)
        .join(' OR ');
      clauses.push(`(${statuses})`);
    }
    const baseParams = {
      SearchSpec: `(${clauses.join(' AND ')})`,
      ViewMode: 'Organization',
      ChildLinks: 'None',
      PageSize: PORTAL_SR_PAGE_SIZE,
    };

    return this.getAllPages<SiebelSRResponse>(endpoint, baseParams);
  }

  /** Pages through every row of a list endpoint; a 404 yields what was read so far */
  private async getAllPages<T extends { Id?: unknown }>(
    endpoint: string,
    baseParams: Record<string, unknown>,
  ): Promise<T[]> {
    const results: T[] = [];
    let offset = 0;
    let total: number | undefined;

    try {
      // Ends on an empty page, the reported total, or a short page
      for (let page = 0; ; page++) {
        const { data, headers } = await this.getWithHeaders<{
          items?: T | T[];
          Id?: string;
          [key: string]: unknown;
        }>(endpoint, {
          ...baseParams,
          StartRowNum: offset,
          ...(page === 0 && { recordcountneeded: true }),
        });

        if (page === 0) {
          const parsed = Number(headers['total-record-count']);
          total = Number.isFinite(parsed) ? parsed : undefined;
          if (total === undefined) {
            this.logger.warn(
              { endpoint },
              'total-record-count header missing, paging until a short page',
            );
          }
        }

        const items = data.items
          ? toArray(data.items)
          : data.Id
            ? [data as T]
            : [];
        results.push(...items);
        offset += items.length;

        if (
          items.length === 0 ||
          (total !== undefined
            ? offset >= total
            : items.length < PORTAL_SR_PAGE_SIZE)
        ) {
          break;
        }
      }
    } catch (error) {
      if (error instanceof SiebelApiError && error.status === 404) {
        return results;
      }
      throw error;
    }

    return results;
  }

  /**
   * True when the contact holds the role on the service request and the link
   * has no end date or one after today. Everything is filtered by SearchSpec.
   */
  async hasActiveServiceRequestContact(
    serviceRequestId: string,
    contactId: string,
    role: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    return this.hasActiveContact(
      `/ServiceRequest/ServiceRequest/${encodeURIComponent(serviceRequestId)}/Contact`,
      contactId,
      role,
      now,
    );
  }

  /** Same check as hasActiveServiceRequestContact, on a case */
  async hasActiveCaseContact(
    caseId: string,
    contactId: string,
    role: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    return this.hasActiveContact(
      `/Cases/Case/${encodeURIComponent(caseId)}/Contact`,
      contactId,
      role,
      now,
    );
  }

  /** True when the contact is linked to the case, in any role, and the link is active */
  async hasActiveCaseContactLink(
    caseId: string,
    contactId: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    return this.hasActiveContact(
      `/Cases/Case/${encodeURIComponent(caseId)}/Contact`,
      contactId,
      undefined,
      now,
    );
  }

  /** Same check as hasActiveCaseContactLink, on a service request */
  async hasActiveServiceRequestContactLink(
    serviceRequestId: string,
    contactId: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    return this.hasActiveContact(
      `/ServiceRequest/ServiceRequest/${encodeURIComponent(serviceRequestId)}/Contact`,
      contactId,
      undefined,
      now,
    );
  }

  private async hasActiveContact(
    endpoint: string,
    contactId: string,
    role: string | undefined,
    now: Date,
  ): Promise<boolean> {
    const roleClause =
      role === undefined ? '' : ` AND [Role]=${quoteSearchSpecValue(role)}`;
    const params = {
      SearchSpec: `([Id]=${quoteSearchSpecValue(contactId)}${roleClause} AND ${activeEndDateClause(now)})`,
      fields: 'Id',
      ViewMode: 'Organization',
      ChildLinks: 'None',
    };

    try {
      const result = await this.get<{
        items?: SiebelCaseContact | SiebelCaseContact[];
        Id?: string;
        [key: string]: unknown;
      }>(endpoint, params);

      return toArray(result.items).length > 0 || !!result.Id;
    } catch (error) {
      if (error instanceof SiebelApiError && error.status === 404) {
        return false;
      }
      throw error;
    }
  }

  /** Contacts on a case whose link has no end date or one after today */
  async getActiveCaseContactsForPortal(
    caseId: string,
    now: Date = new Date(),
  ): Promise<SiebelCaseContact[]> {
    return this.getActiveContactsForPortal(
      `/Cases/Case/${encodeURIComponent(caseId)}/Contact`,
      now,
    );
  }

  /** Same as getActiveCaseContactsForPortal, on a service request */
  async getActiveServiceRequestContactsForPortal(
    serviceRequestId: string,
    now: Date = new Date(),
  ): Promise<SiebelCaseContact[]> {
    return this.getActiveContactsForPortal(
      `/ServiceRequest/ServiceRequest/${encodeURIComponent(serviceRequestId)}/Contact`,
      now,
    );
  }

  private async getActiveContactsForPortal(
    endpoint: string,
    now: Date,
  ): Promise<SiebelCaseContact[]> {
    return this.getAllPages<SiebelCaseContact>(endpoint, {
      SearchSpec: activeEndDateClause(now),
      fields:
        'Id,First Name,Last Name,Date of Birth,Age,Relationship,Role,End Date',
      ViewMode: 'Organization',
      ChildLinks: 'None',
      PageSize: PORTAL_SR_PAGE_SIZE,
    });
  }

  /** Ids of every ICMCYSNProgramsEligibility record on the contact */
  async getEligibilityIdsForPortal(contactId: string): Promise<string[]> {
    const rows = await this.getAllPages<{ Id?: string }>(
      `/ICMContact/ICMContact/${encodeURIComponent(contactId)}/ICMCYSNProgramsEligibility`,
      {
        fields: 'Id',
        ViewMode: 'Organization',
        ChildLinks: 'None',
        PageSize: PORTAL_SR_PAGE_SIZE,
      },
    );
    return rows.map((row) => row.Id).filter((id): id is string => !!id);
  }

  private agreementsEndpoint(contactId: string, eligibilityId: string): string {
    return `/ICMContact/ICMContact/${encodeURIComponent(contactId)}/ICMCYSNProgramsEligibility/${encodeURIComponent(eligibilityId)}/ICMCYDBContactEligibilityAgreements`;
  }

  /**
   * Agreements under one eligibility, restricted to the given status and
   * signatory contact. Returns every agreement field.
   */
  async getAgreementsForPortal(
    query: SiebelPortalAgreementQuery,
  ): Promise<Record<string, unknown>[]> {
    const searchSpec = [
      `${quoteSearchSpecField(query.statusField)}=${quoteSearchSpecValue(query.statusValue)}`,
      `${quoteSearchSpecField(query.signatoryField)}=${quoteSearchSpecValue(query.signatoryContactId)}`,
    ].join(' AND ');

    return this.getAllPages<Record<string, unknown>>(
      this.agreementsEndpoint(query.contactId, query.eligibilityId),
      {
        SearchSpec: `(${searchSpec})`,
        ViewMode: 'Organization',
        ChildLinks: 'None',
        PageSize: PORTAL_SR_PAGE_SIZE,
      },
    );
  }

  /**
   * Attachment records under an agreement (metadata only, no file content),
   * optionally restricted to one Id and/or to a status.
   */
  async getAgreementAttachments(
    contactId: string,
    eligibilityId: string,
    agreementId: string,
    filter: {
      attachmentId?: string;
      statusField?: string;
      statusValue?: string;
    } = {},
  ): Promise<Record<string, unknown>[]> {
    const clauses: string[] = [];
    if (filter.attachmentId !== undefined) {
      clauses.push(`[Id]=${quoteSearchSpecValue(filter.attachmentId)}`);
    }
    if (filter.statusField !== undefined && filter.statusValue !== undefined) {
      clauses.push(
        `${quoteSearchSpecField(filter.statusField)}=${quoteSearchSpecValue(filter.statusValue)}`,
      );
    }

    return this.getAllPages<Record<string, unknown>>(
      `${this.agreementsEndpoint(contactId, eligibilityId)}/${encodeURIComponent(agreementId)}/ICMCYDBAgreementsAttachments`,
      {
        ...(clauses.length > 0 && { SearchSpec: `(${clauses.join(' AND ')})` }),
        ViewMode: 'Organization',
        ChildLinks: 'None',
        PageSize: PORTAL_SR_PAGE_SIZE,
      },
    );
  }

  /** The attachment record with its file as base64 in the "Attachment Id" field */
  async getAttachmentWithContent(
    attachmentId: string,
  ): Promise<Record<string, unknown> | null> {
    try {
      return await this.get<Record<string, unknown>>(
        `/Attachment/Attachment/${encodeURIComponent(attachmentId)}`,
        { inlineattachment: true },
      );
    } catch (error) {
      if (error instanceof SiebelApiError && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  /** True when the contact has at least one eligibility in the given program */
  async hasProgramEligibility(
    contactId: string,
    programName: string,
  ): Promise<boolean> {
    const endpoint = `/ICMContact/ICMContact/${encodeURIComponent(contactId)}/ICMCYSNProgramsEligibility`;
    const params = {
      SearchSpec: `([Program Name]=${quoteSearchSpecValue(programName)})`,
      fields: 'Id',
      ViewMode: 'Organization',
      ChildLinks: 'None',
      PageSize: 1,
    };

    try {
      const result = await this.get<{
        items?: { Id?: string } | { Id?: string }[];
        Id?: string;
      }>(endpoint, params);

      return toArray(result.items).length > 0 || !!result.Id;
    } catch (error) {
      if (error instanceof SiebelApiError && error.status === 404) {
        return false;
      }
      throw error;
    }
  }

  async get<T>(endpoint: string, params?: Record<string, any>): Promise<T> {
    return (await this.getWithHeaders<T>(endpoint, params)).data;
  }

  async getWithHeaders<T>(
    endpoint: string,
    params?: Record<string, any>,
  ): Promise<{ data: T; headers: Record<string, unknown> }> {
    try {
      const headers = await this.getHeaders();
      const url = `${this.baseUrl}${endpoint}`;

      const response = await firstValueFrom(
        this.httpService.get<T>(url, { headers, params }),
      );

      this.logger.trace({ endpoint, params }, 'GET request successful');
      return {
        data: response.data,
        headers: response.headers ?? {},
      };
    } catch (error: unknown) {
      if (error instanceof AxiosError) {
        const errorData = error.response?.data as unknown;
        if (error.response?.status === 404) {
          this.logger.debug({ endpoint, params }, 'Resource not found (404)');
        } else {
          this.logger.error(
            { endpoint, params, status: error.response?.status, err: error },
            'GET request failed',
          );
        }
        throw this.handleError(error, errorData);
      }
      this.logger.error({ endpoint, params, err: error }, 'GET request failed');
      throw new Error('Unexpected error during Siebel GET request');
    }
  }

  // trustedUsername acts as that ICM user for the call, so ICM records them (not the service account) as the creator/assignee
  async createServiceRequest(
    serviceRequestData: unknown,
    trustedUsername?: string,
  ) {
    const endpoint = '/ServiceRequest/ServiceRequest';
    try {
      return await this.put(
        endpoint,
        serviceRequestData,
        undefined,
        trustedUsername,
      );
    } catch (error: unknown) {
      this.logger.error(
        {
          err: error,
          operation: 'createServiceRequest',
          endpoint,
          outcome: 'failure',
        },
        'Failed to create service request',
      );
      throw error;
    }
  }

  // the cases an SR is linked to (the SR's Case child)
  async getServiceRequestCaseIds(serviceRequestId: string): Promise<string[]> {
    const endpoint = `/ServiceRequest/ServiceRequest/${serviceRequestId}/Case`;
    try {
      const result = await this.get<{
        items?: { Id?: string } | { Id?: string }[];
        Id?: string;
      }>(endpoint, { ViewMode: 'Organization', fields: 'Id' });
      const rows = result.items
        ? Array.isArray(result.items)
          ? result.items
          : [result.items]
        : result.Id
          ? [result]
          : [];
      return rows.map((r) => r.Id).filter((id): id is string => !!id);
    } catch (error) {
      if (error instanceof SiebelApiError && error.status === 404) {
        return [];
      }
      throw error;
    }
  }

  // links a service request to a case: the case becomes the SR's primary case
  async linkServiceRequestToCase(
    serviceRequestId: string,
    caseId: string,
    trustedUsername?: string,
  ) {
    const endpoint = `/ServiceRequest/ServiceRequest/${serviceRequestId}/Case`;
    return await this.put(
      endpoint,
      {
        Id: caseId,
        'SSA Primary Field': 'Y',
      },
      undefined,
      trustedUsername,
    );
  }

  async updateServiceRequestStage(
    serviceRequestId: string,
    newStage: string,
  ): Promise<SiebelSRResponse> {
    const endpoint = `/ServiceRequest/ServiceRequest/${serviceRequestId}`;
    const params = {
      ViewMode: 'Catalog',
    };
    const payload = {
      'ICM Stage': newStage,
    };
    this.logger.debug(
      `Updating Service Request ${serviceRequestId} to stage: ${newStage}`,
    );
    try {
      return await this.put(endpoint, payload, params);
    } catch (error) {
      this.logger.error(
        {
          err: error,
          operation: 'updateServiceRequestStage',
          serviceRequestId,
          newStage,
          outcome: 'failure',
        },
        'Failed to update Service Request stage',
      );
      throw error;
    }
  }

  async updateServiceRequestFields(
    serviceRequestId: string,
    fields: Record<string, any>,
  ): Promise<SiebelSRResponse> {
    const endpoint = `/ServiceRequest/ServiceRequest/${serviceRequestId}`;
    const params = {
      ViewMode: 'Organization',
    };

    this.logger.debug(
      { serviceRequestId, fieldNames: Object.keys(fields) },
      'Updating Service Request fields',
    );

    try {
      return await this.put(endpoint, fields, params);
    } catch (error) {
      this.logger.error(
        {
          err: error,
          operation: 'updateServiceRequestFields',
          serviceRequestId,
          fieldNames: Object.keys(fields),
          outcome: 'failure',
        },
        'Failed to update Service Request fields',
      );
      throw error;
    }
  }

  async createAttachment(
    serviceRequestId: string,
    attachmentData: {
      fileName: string;
      fileContent: string; // base64 encoded string
      fileType: string;
      description: string;
      category: string;
      subCategory?: string;
    },
  ) {
    const endpoint = '/Attachment/Attachment';
    const payload = {
      'SR Id': serviceRequestId,
      Id: 'NULL',
      'Memo Id': 'NULL',
      'Memo Number': '',
      Categorie: 'Attachment',
      Category: attachmentData.category,
      'Sub-Category': attachmentData.subCategory ?? '',
      Status: 'Complete',
      FileExt: attachmentData.fileType,
      FileName: attachmentData.fileName,
      'Attachment Id': attachmentData.fileContent,
      Description: attachmentData.description,
    };
    this.logger.debug(
      `Creating attachment for Service Request: ${serviceRequestId}`,
    );
    return await this.put(endpoint, payload);
  }

  async createFormAttachment(
    serviceRequestId: string,
    attachmentData: {
      fileName: string;
      template: string;
      xmlHierarchy: string;
      fileContent: string;
    },
  ) {
    const endpoint = '/ICM REST Forms Upsert/DT Form Instance Orbeon Revise/';
    const payload = {
      Id: 'NULL',
      'SR Id': serviceRequestId,
      Categorie: 'Service Request',
      DocFileExt: 'json',
      DocFileName: attachmentData.fileName,
      'Office Name': 'MCFD',
      Status: 'Complete', // document will be readonly in ICM
      Template: attachmentData.template,
      'Final Flag': 'N',
      'XML Hierarchy': attachmentData.xmlHierarchy,
      'Doc Attachment Id': attachmentData.fileContent,
    };
    return await this.put(endpoint, payload);
  }

  async createProspect(prospectData: {
    ServiceRequestId: string;
    IcmBcscDid: string;
    FirstName: string;
    MiddleName: string;
    LastName: string;
    DateofBirth: string;
    StreetAddress: string;
    City: string;
    Prov: string;
    PostalCode: string;
    EmailAddress: string;
    HomePhone: string;
    AlternatePhone: string;
    Gender: string;
    Relationship: string;
    ApplicantFlag: string;
  }) {
    const endpoint = '/Prospects/SRProspects/';

    const payload = {
      Id: 'NULL',
      'Service Request Id': prospectData.ServiceRequestId,
      'ICM BCSC DID': prospectData.IcmBcscDid,
      'First Name': prospectData.FirstName,
      'Middle Name': prospectData.MiddleName,
      'Last Name': prospectData.LastName,
      'Birth Date': prospectData.DateofBirth,
      'Street Address': prospectData.StreetAddress,
      City: prospectData.City,
      State: prospectData.Prov,
      'Postal Code': prospectData.PostalCode,
      'Email Address': prospectData.EmailAddress,
      'Home Phone #': prospectData.HomePhone,
      'Alternate Phone #': prospectData.AlternatePhone,
      'M/F': prospectData.Gender,
      'Portal Role': prospectData.Relationship,
      'Applicant Flag': prospectData.ApplicantFlag,
    };
    this.logger.debug(
      { serviceRequestId: prospectData.ServiceRequestId },
      'Creating prospect for Service Request',
    );
    return await this.put(endpoint, payload);
  }

  async createSRNotification(
    serviceRequestId: string,
    activityData: CreateNotificationData,
  ) {
    const endpoint = '/Activities/Activities';

    const payload = {
      Id: 'NULL',
      Type: 'Notification',
      'ICM Sub Type': 'Action Required',
      Description:
        activityData.description ??
        `Caregiver Applicant has cancelled their application (${activityData.serviceRequestNumber})`,
      Priority: '3-Standard',
      Status: 'Open',
      'Action By': 'Staff',
      'Activity SR Id': serviceRequestId,
      'Primary Owner Id': activityData.owner,
      //'Service Office Id': activityData.officeId,
    };

    this.logger.debug(
      `Creating notification activity for Service Request: ${serviceRequestId}`,
    );
    return await this.put(
      endpoint,
      payload,
      undefined,
      activityData.assignedTo,
    );
  }

  async createCaseAttachment(
    caseId: string,
    attachmentData: {
      fileName: string;
      fileContent: string;
      fileType: string;
      description: string;
      category: string;
      subCategory?: string;
    },
  ) {
    const endpoint = '/Attachment/Attachment';
    const payload = {
      'Case Id': caseId,
      Id: 'NULL',
      'Memo Id': 'NULL',
      'Memo Number': '',
      Categorie: 'Attachment',
      Category: attachmentData.category,
      'Sub-Category': attachmentData.subCategory ?? '',
      Status: 'Complete',
      FileExt: attachmentData.fileType,
      FileName: attachmentData.fileName,
      'Attachment Id': attachmentData.fileContent,
      Description: attachmentData.description,
    };
    this.logger.debug(`Creating attachment for Case: ${caseId}`);
    return await this.put(endpoint, payload);
  }

  async createCaseNotification(
    caseId: string,
    activityData: CreateNotificationData,
  ) {
    const endpoint = '/Activities/Activities';

    const payload = {
      Id: 'NULL',
      Type: 'Notification',
      'ICM Sub Type': 'Action Required',
      Description:
        activityData.description ??
        `Caregiver has submitted an in-service training certificate (${activityData.caseNumber ?? caseId})`,
      Priority: '3-Standard',
      Status: 'Open',
      'Action By': 'Staff',
      'Case Id': caseId,
      'Primary Owner Id': activityData.owner,
    };

    this.logger.debug(`Creating notification activity for Case: ${caseId}`);

    return await this.put(
      endpoint,
      payload,
      undefined,
      activityData.assignedTo,
    );
  }

  async createHouseholdRemovalNotification(
    caseId: string,
    data: {
      owner: string;
      assignedTo: string;
      caseNumber?: string;
      memberName: string;
      departureDate: string;
    },
  ) {
    return this.createCaseNotification(caseId, {
      owner: data.owner,
      assignedTo: data.assignedTo,
      caseNumber: data.caseNumber,
      description: `Caregiver reports household member ${data.memberName} is leaving the home on ${data.departureDate} (${data.caseNumber ?? caseId}). Please set the contact end date.`,
    });
  }

  async getIcmContactById(contactId: string): Promise<IcmContactDetail | null> {
    const endpoint = `/ICMContact/ICMContact/${contactId}`;
    const params = {
      fields: 'Id,First Name,Last Name,Birth Date,Primary Email',
      ChildLinks: 'None',
      ViewMode: 'Organization',
    };

    try {
      return await this.get<IcmContactDetail>(endpoint, params);
    } catch (error) {
      if (error instanceof SiebelApiError && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  async getIcmServiceRequestById(srId: string): Promise<SiebelSRDetail | null> {
    const endpoint = `/ServiceRequest/ServiceRequest/${srId}`;
    const params = {
      fields:
        'Id, Service Request Number, Assigned To Id, Assigned To, Status, ICM Stage, Resolution, Service Office, Assigned To',
      ChildLinks: 'None',
      ViewMode: 'Organization',
    };
    try {
      return await this.get<SiebelSRDetail>(endpoint, params);
    } catch (error) {
      if (error instanceof SiebelApiError && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  async getOpenResourceCasesByContactId(
    contactId: string,
  ): Promise<SiebelResourceCase[]> {
    const endpoint = '/Cases/Case';
    const params = {
      SearchSpec: `([Key Player Id] = '${contactId}' AND [Type] = 'Resource' AND [Status] = 'Open')`,
      ViewMode: 'Catalog',
      fields:
        'Id,Status,Created Date,Reopened Date,Assigned To Id,Assigned To,Case Num,Office Name,Case Sub Type',
      ChildLinks: 'None',
    };

    try {
      const result = await this.get<{
        items?: SiebelResourceCase | SiebelResourceCase[];
        Id?: string;
        [key: string]: unknown;
      }>(endpoint, params);

      if (result.items) {
        return Array.isArray(result.items) ? result.items : [result.items];
      }

      // single result returned directly without items wrapper
      if (result.Id) {
        return [result as unknown as SiebelResourceCase];
      }

      return [];
    } catch (error) {
      if (error instanceof SiebelApiError && error.status === 404) {
        return [];
      }
      throw error;
    }
  }

  async put<T>(
    endpoint: string,
    data?: unknown,
    params?: Record<string, any>,
    trustedUsernameOverride?: string,
  ): Promise<T> {
    try {
      const headers = await this.getHeaders(trustedUsernameOverride);
      const url = `${this.baseUrl}${endpoint}`;

      const response = await firstValueFrom(
        this.httpService.put<T>(url, data, { headers, params }),
      );

      this.logger.debug({ endpoint, params }, 'PUT request successful');
      return response.data;
    } catch (error: unknown) {
      if (error instanceof AxiosError) {
        const errorData = error.response?.data as unknown;
        this.logger.error(
          { endpoint, params, status: error.response?.status, err: error },
          'PUT request failed',
        );
        throw this.handleError(error, errorData);
      }
      this.logger.error({ endpoint, params, err: error }, 'PUT request failed');
      throw new Error('Unexpected error during Siebel PUT request');
    }
  }

  async getActiveCaregiverType(
    contactId: string,
    caregiverType: IcmCaregiverType,
  ): Promise<CaregiverTypeItem | null> {
    const endpoint = `/ICMContact/ICMContact/${contactId}/CaregiverTypes`;
    const params = {
      //SearchSpec: `([Caregiver Type] = '${caregiverType}')`,
      ChildLinks: 'None',
      ViewMode: 'Organization',
      PageSize: '100', // unlikely, but to enable in testing environment
    };

    try {
      const raw = await this.get<CaregiverTypesResponse>(endpoint, params);
      const items: CaregiverTypeItem[] = raw.items
        ? Array.isArray(raw.items)
          ? raw.items
          : [raw.items]
        : (raw as unknown as CaregiverTypeItem).Id
          ? [raw as unknown as CaregiverTypeItem]
          : [];
      const active = items.find(
        (item) => item['Caregiver Type'] === caregiverType && !item['End Date'],
      );
      return active ?? null;
    } catch (error) {
      if (error instanceof SiebelApiError && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  async getNewKinshipSRsForProspectiveCaregivers(): Promise<
    SiebelSRResponse[]
  > {
    const params = {
      SearchSpec: `([SR Type]='Caregiver Application' AND [SR Sub Type]='Kinship' AND [ICM Stage]='Referral' AND [Primary Contact Id] <> '' AND [Primary Contact Id] <> 'No Match Row Id' AND [Status]='Open')`,
      fields: 'Id,Primary Contact Id,ICM Stage,SR Sub Type,Resolution',
      ViewMode: 'Organization',
      ChildLinks: 'None',
      PageSize: '100',
    };

    // get 100 Kinship Applications in the Referral Stage with a Primary Contact
    const result = await this.get<SiebelSRsResponse>(
      '/ServiceRequest/ServiceRequest',
      params,
    );

    const srs: SiebelSRResponse[] = result.items
      ? Array.isArray(result.items)
        ? result.items
        : [result.items]
      : [];

    const matched = await Promise.all(
      srs.map(async (sr) => {
        if (sr['Resolution'] === 'Withdrawn') return null; // we should skip withdrawn kinship applications
        const contactId = sr['Primary Contact Id'];
        if (!contactId) return null;
        const caregiverType = await this.getActiveCaregiverType(
          contactId,
          IcmCaregiverType.PROSPECTIVE_CAREGIVER,
        );
        return caregiverType ? sr : null;
      }),
    );

    return matched.filter((sr): sr is SiebelSRResponse => sr !== null);
  }

  private handleError(error: AxiosError, errorData: unknown): SiebelApiError {
    const upstreamMessage = (errorData as { message?: string })?.message;
    if (error.response?.status === 401) {
      return new SiebelApiError(
        upstreamMessage ||
          'Unauthorized: Check your Siebel credentials and trusted username',
        401,
      );
    }

    if (error.response?.status === 403) {
      return new SiebelApiError(
        upstreamMessage ||
          'Forbidden: Insufficient permissions or blacklisted user',
        403,
      );
    }

    const message =
      upstreamMessage || error.message || 'Siebel API request failed';

    return new SiebelApiError(message, error.response?.status);
  }
}
