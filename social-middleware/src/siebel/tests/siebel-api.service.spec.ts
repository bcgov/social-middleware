import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { AxiosError } from 'axios';
import { PinoLogger } from 'nestjs-pino';
import { of, throwError } from 'rxjs';
import { IcmCaregiverType } from '../enums/icm-caregiver-type.enum';
import {
  SiebelApiError,
  SiebelApiService,
  SiebelCaseContact,
} from '../siebel-api.service';
import { SiebelAuthService } from '../siebel-auth.service';

const mockLogger = {
  setContext: jest.fn(),
  trace: jest.fn(),
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
};

const mockSiebelAuthService = {
  getAccessToken: jest.fn().mockResolvedValue('mock-token'),
};

const mockConfigService = {
  get: jest.fn((key: string) => {
    const config: Record<string, string> = {
      SIEBEL_APS_BASE_URL: 'https://siebel.example.com',
      SIEBEL_TRUSTED_USERNAME: 'trusted-user',
    };
    return config[key];
  }),
};

describe('SiebelApiService.getContactByBcscId', () => {
  let service: SiebelApiService;
  let httpService: { get: jest.Mock };

  beforeEach(async () => {
    httpService = { get: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SiebelApiService,
        { provide: HttpService, useValue: httpService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: SiebelAuthService, useValue: mockSiebelAuthService },
        { provide: PinoLogger, useValue: mockLogger },
      ],
    }).compile();

    service = module.get<SiebelApiService>(SiebelApiService);
    jest.clearAllMocks();
    mockSiebelAuthService.getAccessToken.mockResolvedValue('mock-token');
  });

  it('returns null when ICM returns no items', async () => {
    httpService.get.mockReturnValue(of({ data: {} }));

    const result = await service.getContactByBcscId('did-123');

    expect(result).toBeNull();
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.objectContaining({ bcscId: 'did-123' }),
      expect.stringContaining('No contact found'),
    );
  });

  it('throws and logs when multiple contacts are returned', async () => {
    const mockResponse = {
      items: [
        { Id: 'contact-1', 'ICM BCSC DID': 'did-123' },
        { Id: 'contact-2', 'ICM BCSC DID': 'did-123' },
      ],
    };
    httpService.get.mockReturnValue(of({ data: mockResponse }));

    await expect(service.getContactByBcscId('did-123')).rejects.toThrow(
      'Duplicate ICM contacts for BCSC ID: did-123',
    );
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.objectContaining({ bcscId: 'did-123', count: 2 }),
      expect.stringContaining('Multiple contacts'),
    );
  });

  it('throws and logs when the HTTP call fails', async () => {
    const axiosError = new AxiosError('Network error');
    httpService.get.mockReturnValue(throwError(() => axiosError));

    await expect(service.getContactByBcscId('did-123')).rejects.toThrow();
    expect(mockLogger.error).toHaveBeenCalled();
  });
});

// ─── shared helpers ───────────────────────────────────────────────────────────

const createAxiosError = (status: number, data?: unknown): AxiosError => {
  const error = new AxiosError('Request failed');
  Object.defineProperty(error, 'response', {
    value: { status, data, statusText: 'Error', headers: {}, config: {} },
    writable: true,
    configurable: true,
  });
  return error;
};

const makeModule = async (
  httpService: { get?: jest.Mock; put?: jest.Mock },
  configOverrides: Record<string, string> = {},
): Promise<SiebelApiService> => {
  const configValues: Record<string, string> = {
    SIEBEL_APS_BASE_URL: 'https://siebel.example.com',
    SIEBEL_TRUSTED_USERNAME: 'trusted-user',
    ...configOverrides,
  };

  const module: TestingModule = await Test.createTestingModule({
    providers: [
      SiebelApiService,
      { provide: HttpService, useValue: httpService },
      {
        provide: ConfigService,
        useValue: {
          get: jest.fn(
            (key: string, fallback?: string) => configValues[key] ?? fallback,
          ),
        },
      },
      { provide: SiebelAuthService, useValue: mockSiebelAuthService },
      { provide: PinoLogger, useValue: mockLogger },
    ],
  }).compile();

  return module.get<SiebelApiService>(SiebelApiService);
};

// ─── get() ────────────────────────────────────────────────────────────────────

describe('SiebelApiService - get()', () => {
  let service: SiebelApiService;
  let httpGet: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockSiebelAuthService.getAccessToken.mockResolvedValue('mock-token');
    httpGet = jest.fn();
    service = await makeModule({ get: httpGet });
  });

  it('returns response data on success', async () => {
    httpGet.mockReturnValue(of({ data: { Id: 'abc' } }));
    const result = await service.get('/some/endpoint');
    expect(result).toEqual({ Id: 'abc' });
  });

  it('calls the correct URL', async () => {
    httpGet.mockReturnValue(of({ data: {} }));
    await service.get('/some/endpoint', { foo: 'bar' });
    expect(httpGet).toHaveBeenCalledWith(
      'https://siebel.example.com/some/endpoint',
      expect.objectContaining({ params: { foo: 'bar' } }),
    );
  });

  it('includes the Bearer token and trusted username in headers', async () => {
    httpGet.mockReturnValue(of({ data: {} }));
    await service.get('/some/endpoint');
    const headers = (
      httpGet.mock.calls[0][1] as { headers: Record<string, string> }
    ).headers;
    expect(headers['Authorization']).toBe('Bearer mock-token');
    expect(headers['X-ICM-TrustedUsername']).toBe('trusted-user');
  });

  it('throws with unauthorized message on 401', async () => {
    httpGet.mockReturnValue(throwError(() => createAxiosError(401)));
    await expect(service.get('/endpoint')).rejects.toThrow(
      'Unauthorized: Check your Siebel credentials and trusted username',
    );
  });

  it('throws with forbidden message on 403', async () => {
    httpGet.mockReturnValue(throwError(() => createAxiosError(403)));
    await expect(service.get('/endpoint')).rejects.toThrow(
      'Forbidden: Insufficient permissions or blacklisted user',
    );
  });

  it('uses the error data message when available', async () => {
    httpGet.mockReturnValue(
      throwError(() => createAxiosError(500, { message: 'ICM is down' })),
    );
    await expect(service.get('/endpoint')).rejects.toThrow('ICM is down');
  });

  it('throws a generic error for non-AxiosErrors', async () => {
    httpGet.mockReturnValue(throwError(() => new Error('socket hang up')));
    await expect(service.get('/endpoint')).rejects.toThrow(
      'Unexpected error during Siebel GET request',
    );
  });
});

// ─── put() ────────────────────────────────────────────────────────────────────

describe('SiebelApiService - put()', () => {
  let service: SiebelApiService;
  let httpPut: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockSiebelAuthService.getAccessToken.mockResolvedValue('mock-token');
    httpPut = jest.fn();
    service = await makeModule({ put: httpPut });
  });

  it('returns response data on success', async () => {
    httpPut.mockReturnValue(of({ data: { items: { Id: 'sr-001' } } }));
    const result = await service.put('/some/endpoint', { field: 'value' });
    expect(result).toEqual({ items: { Id: 'sr-001' } });
  });

  it('calls the correct URL with data and params', async () => {
    httpPut.mockReturnValue(of({ data: {} }));
    await service.put(
      '/ServiceRequest/ServiceRequest',
      { key: 'val' },
      { ViewMode: 'Catalog' },
    );
    expect(httpPut).toHaveBeenCalledWith(
      'https://siebel.example.com/ServiceRequest/ServiceRequest',
      { key: 'val' },
      expect.objectContaining({ params: { ViewMode: 'Catalog' } }),
    );
  });

  it('throws with unauthorized message on 401', async () => {
    httpPut.mockReturnValue(throwError(() => createAxiosError(401)));
    await expect(service.put('/endpoint', {})).rejects.toThrow(
      'Unauthorized: Check your Siebel credentials and trusted username',
    );
  });

  it('throws with forbidden message on 403', async () => {
    httpPut.mockReturnValue(throwError(() => createAxiosError(403)));
    await expect(service.put('/endpoint', {})).rejects.toThrow(
      'Forbidden: Insufficient permissions or blacklisted user',
    );
  });

  it('throws a generic error for non-AxiosErrors', async () => {
    httpPut.mockReturnValue(throwError(() => new Error('timeout')));
    await expect(service.put('/endpoint', {})).rejects.toThrow(
      'Unexpected error during Siebel PUT request',
    );
  });
});

// ─── getCaseContacts() ────────────────────────────────────────────────────────

describe('SiebelApiService - getCaseContacts()', () => {
  it('queries the case contacts child endpoint with the correct params', async () => {
    const httpGet = jest.fn().mockReturnValue(of({ data: { items: [] } }));
    const service = await makeModule({ get: httpGet });

    await service.getCaseContacts('1-52XHAQJ');

    expect(httpGet).toHaveBeenCalledWith(
      'https://siebel.example.com/Cases/Case/1-52XHAQJ/Contact',
      expect.objectContaining({
        params: {
          ViewMode: 'Organization',
          fields:
            'Id,Relationship,Last Name,First Name,End Date,Date of Birth,Age,Person ID ICM',
        },
      }),
    );
  });

  it('returns the items array when present', async () => {
    const contacts: SiebelCaseContact[] = [
      {
        Id: '1-52MIU51',
        Relationship: 'Key player',
        'First Name': 'Molly',
        'Last Name': 'Moore',
        'End Date': '',
        'Date of Birth': '08/29/1985',
        Age: '41',
        'Person ID ICM': '1-11066245830',
      },
    ];
    const httpGet = jest
      .fn()
      .mockReturnValue(of({ data: { items: contacts } }));
    const service = await makeModule({ get: httpGet });

    const result = await service.getCaseContacts('1-52XHAQJ');

    expect(result).toEqual(contacts);
  });

  it('wraps a single contact returned without the items wrapper', async () => {
    const contact = { Id: '1-52MIU51', Relationship: 'Key player' };
    const httpGet = jest.fn().mockReturnValue(of({ data: contact }));
    const service = await makeModule({ get: httpGet });

    const result = await service.getCaseContacts('1-52XHAQJ');

    expect(result).toEqual([contact]);
  });

  it('returns an empty array when the response has no items', async () => {
    const httpGet = jest.fn().mockReturnValue(of({ data: {} }));
    const service = await makeModule({ get: httpGet });

    const result = await service.getCaseContacts('1-52XHAQJ');

    expect(result).toEqual([]);
  });

  it('returns an empty array on 404', async () => {
    const httpGet = jest
      .fn()
      .mockReturnValue(throwError(() => createAxiosError(404)));
    const service = await makeModule({ get: httpGet });

    const result = await service.getCaseContacts('1-52XHAQJ');

    expect(result).toEqual([]);
  });
});

// ─── getServiceRequestsByBcscId() ─────────────────────────────────────────────

describe('SiebelApiService - getServiceRequestsByBcscId()', () => {
  let service: SiebelApiService;
  let httpGet: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockSiebelAuthService.getAccessToken.mockResolvedValue('mock-token');
    httpGet = jest.fn();
    service = await makeModule({ get: httpGet });
  });

  it('returns an empty items array when no items in response', async () => {
    httpGet.mockReturnValue(of({ data: {} }));
    const result = await service.getServiceRequestsByBcscId('did-123');
    expect(result.items).toEqual([]);
  });

  it('normalizes a single item object to an array', async () => {
    const item = { Id: 'sr-001', 'ICM Stage': 'Application' };
    httpGet.mockReturnValue(of({ data: { items: item } }));
    const result = await service.getServiceRequestsByBcscId('did-123');
    expect(result.items).toEqual([item]);
  });

  it('passes through an array of items unchanged', async () => {
    const items = [
      { Id: 'sr-001', 'ICM Stage': 'Application' },
      { Id: 'sr-002', 'ICM Stage': 'Screening' },
    ];
    httpGet.mockReturnValue(of({ data: { items } }));
    const result = await service.getServiceRequestsByBcscId('did-123');
    expect(result.items).toEqual(items);
  });
});

// ─── updateServiceRequestStage() ──────────────────────────────────────────────

describe('SiebelApiService - updateServiceRequestStage()', () => {
  let service: SiebelApiService;
  let httpPut: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockSiebelAuthService.getAccessToken.mockResolvedValue('mock-token');
    httpPut = jest.fn().mockReturnValue(of({ data: {} }));
    service = await makeModule({ put: httpPut });
  });

  it('calls the correct endpoint with the new stage payload', async () => {
    await service.updateServiceRequestStage('sr-001', 'Screening');

    expect(httpPut).toHaveBeenCalledWith(
      'https://siebel.example.com/ServiceRequest/ServiceRequest/sr-001',
      { 'ICM Stage': 'Screening' },
      expect.objectContaining({ params: { ViewMode: 'Catalog' } }),
    );
  });

  it('rethrows errors from the PUT call', async () => {
    httpPut.mockReturnValue(
      throwError(() => createAxiosError(500, { message: 'Siebel error' })),
    );
    await expect(
      service.updateServiceRequestStage('sr-001', 'Screening'),
    ).rejects.toThrow('Siebel error');
  });
});

// ─── updateServiceRequestFields() ─────────────────────────────────────────────

describe('SiebelApiService - updateServiceRequestFields()', () => {
  let service: SiebelApiService;
  let httpPut: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockSiebelAuthService.getAccessToken.mockResolvedValue('mock-token');
    httpPut = jest.fn().mockReturnValue(of({ data: {} }));
    service = await makeModule({ put: httpPut });
  });

  it('sends the provided fields to the SR endpoint', async () => {
    await service.updateServiceRequestFields('sr-001', {
      'ICM BCSC DID': 'bcsc-did-999',
    });

    expect(httpPut).toHaveBeenCalledWith(
      'https://siebel.example.com/ServiceRequest/ServiceRequest/sr-001',
      { 'ICM BCSC DID': 'bcsc-did-999' },
      expect.objectContaining({ params: { ViewMode: 'Organization' } }),
    );
  });

  it('rethrows errors from the PUT call', async () => {
    httpPut.mockReturnValue(
      throwError(() => createAxiosError(500, { message: 'Siebel error' })),
    );
    await expect(
      service.updateServiceRequestFields('sr-001', { field: 'value' }),
    ).rejects.toThrow('Siebel error');
  });
});

describe('SiebelApiService - updateServiceRequestFields()', () => {
  let service: SiebelApiService;
  let httpPut: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockSiebelAuthService.getAccessToken.mockResolvedValue('mock-token');
    httpPut = jest.fn().mockReturnValue(of({ data: {} }));
    service = await makeModule({ put: httpPut });
  });

  it('calls the correct endpoint with the provided fields', async () => {
    await service.updateServiceRequestFields('sr-001', { Status: 'Closed' });

    expect(httpPut).toHaveBeenCalledWith(
      'https://siebel.example.com/ServiceRequest/ServiceRequest/sr-001',
      { Status: 'Closed' },
      expect.objectContaining({ params: { ViewMode: 'Organization' } }),
    );
  });
});

// ─── createAttachment() ───────────────────────────────────────────────────────

describe('SiebelApiService - createAttachment()', () => {
  it('maps attachment data to the correct Siebel payload fields', async () => {
    const httpPut = jest.fn().mockReturnValue(of({ data: {} }));
    const service = await makeModule({ put: httpPut });

    await service.createAttachment('sr-001', {
      fileName: 'consent.pdf',
      fileContent: 'base64encodedcontent',
      fileType: 'pdf',
      description: 'Consent form',
      category: 'Consent',
    });

    expect(httpPut).toHaveBeenCalledWith(
      'https://siebel.example.com/Attachment/Attachment',
      expect.objectContaining({
        'SR Id': 'sr-001',
        FileName: 'consent.pdf',
        'Attachment Id': 'base64encodedcontent',
        FileExt: 'pdf',
        Category: 'Consent',
      }),
      expect.anything(),
    );
  });
});

// ─── createFormAttachment() ───────────────────────────────────────────────────

describe('SiebelApiService - createFormAttachment()', () => {
  it('maps form attachment data to the correct Siebel payload fields', async () => {
    const httpPut = jest.fn().mockReturnValue(of({ data: {} }));
    const service = await makeModule({ put: httpPut });

    await service.createFormAttachment('sr-001', {
      fileName: 'form.json',
      template: 'caregiverForm',
      xmlHierarchy: '<xml/>',
      fileContent: 'base64content',
    });

    expect(httpPut).toHaveBeenCalledWith(
      expect.stringContaining('ICM REST Forms Upsert'),
      expect.objectContaining({
        'SR Id': 'sr-001',
        DocFileName: 'form.json',
        Template: 'caregiverForm',
        'XML Hierarchy': '<xml/>',
        'Doc Attachment Id': 'base64content',
      }),
      expect.anything(),
    );
  });
});

// ─── createProspect() ────────────────────────────────────────────────────────

describe('SiebelApiService - createProspect()', () => {
  it('maps prospect data to the correct Siebel payload fields', async () => {
    const httpPut = jest.fn().mockReturnValue(of({ data: {} }));
    const service = await makeModule({ put: httpPut });

    await service.createProspect({
      ServiceRequestId: 'sr-001',
      IcmBcscDid: 'bcsc-did-001',
      FirstName: 'Jane',
      MiddleName: '',
      LastName: 'Doe',
      DateofBirth: '03/15/1990',
      StreetAddress: '123 Main St',
      City: 'Victoria',
      Prov: 'BC',
      PostalCode: 'V8V 1A1',
      EmailAddress: 'jane@example.com',
      HomePhone: '250-555-0100',
      AlternatePhone: '',
      Gender: 'F',
      Relationship: 'Primary',
      ApplicantFlag: 'Y',
    });

    expect(httpPut).toHaveBeenCalledWith(
      expect.stringContaining('SRProspects'),
      expect.objectContaining({
        'Service Request Id': 'sr-001',
        'ICM BCSC DID': 'bcsc-did-001',
        'First Name': 'Jane',
        'Last Name': 'Doe',
        'Birth Date': '03/15/1990',
        'M/F': 'F',
        'Portal Role': 'Primary',
        'Applicant Flag': 'Y',
      }),
      expect.anything(),
    );
  });
});

// ─── getActiveCaregiverType() ─────────────────────────────────────────────────

describe('SiebelApiService - getActiveCaregiverType()', () => {
  let service: SiebelApiService;
  let httpGet: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockSiebelAuthService.getAccessToken.mockResolvedValue('mock-token');
    httpGet = jest.fn();
    service = await makeModule({ get: httpGet });
  });

  it('returns the matching active record', async () => {
    httpGet.mockReturnValue(
      of({
        data: {
          items: [
            {
              Id: 'ct-1',
              'Caregiver Type': 'Prospective Caregiver',
              'End Date': '',
            },
          ],
        },
      }),
    );

    const result = await service.getActiveCaregiverType(
      'contact-001',
      IcmCaregiverType.PROSPECTIVE_CAREGIVER,
    );

    expect(result).toEqual(
      expect.objectContaining({
        Id: 'ct-1',
        'Caregiver Type': 'Prospective Caregiver',
      }),
    );
  });

  it('ignores records with an End Date set', async () => {
    httpGet.mockReturnValue(
      of({
        data: {
          items: [
            {
              Id: 'ct-1',
              'Caregiver Type': 'Prospective Caregiver',
              'End Date': '01/01/2020',
            },
          ],
        },
      }),
    );

    const result = await service.getActiveCaregiverType(
      'contact-001',
      IcmCaregiverType.PROSPECTIVE_CAREGIVER,
    );

    expect(result).toBeNull();
  });

  it('returns null when no record matches the caregiver type', async () => {
    httpGet.mockReturnValue(
      of({
        data: {
          items: [{ Id: 'ct-1', 'Caregiver Type': 'FCH', 'End Date': '' }],
        },
      }),
    );

    const result = await service.getActiveCaregiverType(
      'contact-001',
      IcmCaregiverType.PROSPECTIVE_CAREGIVER,
    );

    expect(result).toBeNull();
  });

  it('returns the first match when multiple active records exist (does not throw)', async () => {
    httpGet.mockReturnValue(
      of({
        data: {
          items: [
            {
              Id: 'ct-1',
              'Caregiver Type': 'Prospective Caregiver',
              'End Date': '',
            },
            {
              Id: 'ct-2',
              'Caregiver Type': 'Prospective Caregiver',
              'End Date': '',
            },
          ],
        },
      }),
    );

    const result = await service.getActiveCaregiverType(
      'contact-001',
      IcmCaregiverType.PROSPECTIVE_CAREGIVER,
    );

    expect(result?.Id).toBe('ct-1');
  });

  it('returns null on 404 (no CaregiverTypes records for contact)', async () => {
    httpGet.mockReturnValue(
      throwError(() => createAxiosError(404, { ERROR: 'no data' })),
    );

    const result = await service.getActiveCaregiverType(
      'contact-001',
      IcmCaregiverType.PROSPECTIVE_CAREGIVER,
    );

    expect(result).toBeNull();
  });

  it('rethrows non-404 errors', async () => {
    httpGet.mockReturnValue(
      throwError(() => createAxiosError(500, { message: 'ICM down' })),
    );

    await expect(
      service.getActiveCaregiverType(
        'contact-001',
        IcmCaregiverType.PROSPECTIVE_CAREGIVER,
      ),
    ).rejects.toThrow('ICM down');
  });
});

// ─── getIcmContactById() ───────────────────────────────────────────────────────

describe('SiebelApiService - getIcmContactById()', () => {
  let service: SiebelApiService;
  let httpGet: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockSiebelAuthService.getAccessToken.mockResolvedValue('mock-token');
    httpGet = jest.fn();
    service = await makeModule({ get: httpGet });
  });

  it('returns contact details when found', async () => {
    const contact = {
      Id: 'contact-001',
      'First Name': 'Jane',
      'Last Name': 'Doe',
      'Birth Date': '01/15/1990',
      'Primary Email': 'jane@example.com',
    };
    httpGet.mockReturnValue(of({ data: contact }));

    const result = await service.getIcmContactById('contact-001');

    expect(result).toEqual(contact);
  });

  it('returns null on 404', async () => {
    httpGet.mockReturnValue(
      throwError(() => createAxiosError(404, { ERROR: 'no data' })),
    );

    const result = await service.getIcmContactById('contact-001');

    expect(result).toBeNull();
  });

  it('rethrows non-404 errors', async () => {
    httpGet.mockReturnValue(
      throwError(() => createAxiosError(500, { message: 'ICM down' })),
    );

    await expect(service.getIcmContactById('contact-001')).rejects.toThrow(
      'ICM down',
    );
  });
});

// ─── getNewKinshipSRsForProspectiveCaregivers() ────────────────────────────────

describe('SiebelApiService - getNewKinshipSRsForProspectiveCaregivers()', () => {
  let service: SiebelApiService;
  let httpGet: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockSiebelAuthService.getAccessToken.mockResolvedValue('mock-token');
    httpGet = jest.fn();
    service = await makeModule({ get: httpGet });
  });

  it('includes both exclusions in the SearchSpec', async () => {
    httpGet.mockReturnValue(of({ data: { items: [] } }));

    await service.getNewKinshipSRsForProspectiveCaregivers();

    const params = (
      httpGet.mock.calls[0][1] as { params: { SearchSpec: string } }
    ).params;
    expect(params.SearchSpec).toContain("[Primary Contact Id] <> ''");
    expect(params.SearchSpec).toContain(
      "[Primary Contact Id] <> 'No Match Row Id'",
    );
  });

  it('returns only SRs whose contact has an active Prospective Caregiver type', async () => {
    httpGet
      .mockReturnValueOnce(
        of({
          data: {
            items: [
              { Id: 'sr-001', 'Primary Contact Id': 'contact-001' },
              { Id: 'sr-002', 'Primary Contact Id': 'contact-002' },
            ],
          },
        }),
      )
      // first contact: has the caregiver type
      .mockReturnValueOnce(
        of({
          data: {
            items: [
              {
                Id: 'ct-1',
                'Caregiver Type': 'Prospective Caregiver',
                'End Date': '',
              },
            ],
          },
        }),
      )
      // second contact: 404, no caregiver types at all
      .mockReturnValueOnce(
        throwError(() => createAxiosError(404, { ERROR: 'no data' })),
      );

    const result = await service.getNewKinshipSRsForProspectiveCaregivers();

    expect(result).toEqual([
      { Id: 'sr-001', 'Primary Contact Id': 'contact-001' },
    ]);
  });

  it('normalizes a single SR item to an array', async () => {
    httpGet
      .mockReturnValueOnce(
        of({
          data: {
            items: { Id: 'sr-001', 'Primary Contact Id': 'contact-001' },
          },
        }),
      )
      .mockReturnValueOnce(
        of({
          data: {
            items: [
              {
                Id: 'ct-1',
                'Caregiver Type': 'Prospective Caregiver',
                'End Date': '',
              },
            ],
          },
        }),
      );

    const result = await service.getNewKinshipSRsForProspectiveCaregivers();

    expect(result).toHaveLength(1);
    expect(result[0].Id).toBe('sr-001');
  });
});

// ─── get() — 404 log level ──────────────────────────────────────────────────

describe('SiebelApiService - get() 404 logging', () => {
  let service: SiebelApiService;
  let httpGet: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockSiebelAuthService.getAccessToken.mockResolvedValue('mock-token');
    httpGet = jest.fn();
    service = await makeModule({ get: httpGet });
  });

  it('logs 404s at debug level, not error', async () => {
    httpGet.mockReturnValue(
      throwError(() => createAxiosError(404, { ERROR: 'no data' })),
    );

    await expect(service.get('/endpoint')).rejects.toThrow();

    expect(mockLogger.debug).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: '/endpoint' }),
      expect.stringContaining('404'),
    );
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  it('still logs non-404 errors at error level', async () => {
    httpGet.mockReturnValue(
      throwError(() => createAxiosError(500, { message: 'ICM down' })),
    );

    await expect(service.get('/endpoint')).rejects.toThrow();

    expect(mockLogger.error).toHaveBeenCalled();
  });

  it('throws a SiebelApiError carrying the HTTP status', async () => {
    httpGet.mockReturnValue(
      throwError(() => createAxiosError(404, { ERROR: 'no data' })),
    );

    await expect(service.get('/endpoint')).rejects.toThrow(SiebelApiError);
    await expect(service.get('/endpoint')).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe('SiebelApiService - createHouseholdRemovalNotification()', () => {
  let service: SiebelApiService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockSiebelAuthService.getAccessToken.mockResolvedValue('mock-token');
    service = await makeModule({ put: jest.fn() });
  });

  const data = {
    owner: 'sw-1',
    assignedTo: 'SWORKER',
    caseNumber: 'RC-1',
    memberName: 'Sam Lee',
    departureDate: '2026-11-01',
  };

  it('creates a case notification naming the member and the departure date', async () => {
    const spy = jest
      .spyOn(service, 'createCaseNotification')
      .mockResolvedValue({});
    await service.createHouseholdRemovalNotification('case-1', data);

    expect(spy).toHaveBeenCalledWith('case-1', {
      owner: 'sw-1',
      assignedTo: 'SWORKER',
      caseNumber: 'RC-1',
      description: expect.stringMatching(/Sam Lee.*2026-11-01.*RC-1/) as string,
    });
  });

  it('falls back to the case id in the text when there is no case number', async () => {
    const spy = jest
      .spyOn(service, 'createCaseNotification')
      .mockResolvedValue({});
    await service.createHouseholdRemovalNotification('case-1', {
      ...data,
      caseNumber: undefined,
    });

    expect(spy).toHaveBeenCalledWith(
      'case-1',
      expect.objectContaining({
        description: expect.stringContaining('(case-1)') as string,
      }),
    );
  });
});

describe('SiebelApiService portal SR lookups', () => {
  let service: SiebelApiService;
  let httpService: { get: jest.Mock };

  const query = {
    contactId: 'c/1',
    srType: 'Child Youth Disability Benefit',
    activeStatuses: ['Open'],
  };
  const rows = (count: number, start = 0) =>
    Array.from({ length: count }, (_, i) => ({ Id: `sr-${start + i}` }));
  const page = (items: unknown[], total?: number) =>
    of({
      data: { items },
      headers: total === undefined ? {} : { 'total-record-count': `${total}` },
    });

  beforeEach(async () => {
    httpService = { get: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SiebelApiService,
        { provide: HttpService, useValue: httpService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: SiebelAuthService, useValue: mockSiebelAuthService },
        { provide: PinoLogger, useValue: mockLogger },
      ],
    }).compile();
    service = module.get<SiebelApiService>(SiebelApiService);
    jest.clearAllMocks();
    mockSiebelAuthService.getAccessToken.mockResolvedValue('mock-token');
  });

  const paramsOf = (call: number) =>
    (httpService.get.mock.calls[call] as [string, { params: any }])[1]
      .params as Record<string, unknown>;

  it('filters by type and status on the contact SR child, asks for all fields and the count', async () => {
    httpService.get.mockReturnValue(page(rows(1), 1));

    await service.getServiceRequestsForPortal({
      ...query,
      srSubType: 'Sub',
      activeStatuses: ['Open', 'In Progress'],
    });

    const params = paramsOf(0);
    expect((httpService.get.mock.calls[0] as [string])[0]).toBe(
      'https://siebel.example.com/ICMContact/ICMContact/c%2F1/ServiceRequest',
    );
    expect(params.SearchSpec).toBe(
      "([SR Type]='Child Youth Disability Benefit' AND [SR Sub Type]='Sub' AND ([Status]='Open' OR [Status]='In Progress'))",
    );
    expect(params.fields).toBeUndefined();
    expect(params.recordcountneeded).toBe(true);
    expect(params.StartRowNum).toBe(0);
  });

  it('pages by offset until the total-record-count is reached', async () => {
    httpService.get
      .mockReturnValueOnce(page(rows(100), 250))
      .mockReturnValueOnce(page(rows(100, 100)))
      .mockReturnValueOnce(page(rows(50, 200)));

    const result = await service.getServiceRequestsForPortal(query);

    expect(result).toHaveLength(250);
    expect(httpService.get).toHaveBeenCalledTimes(3);
    expect(paramsOf(1).StartRowNum).toBe(100);
    expect(paramsOf(2).StartRowNum).toBe(200);
    expect(paramsOf(1).recordcountneeded).toBeUndefined();
  });

  it('does not request an extra page when the total is an exact multiple', async () => {
    httpService.get
      .mockReturnValueOnce(page(rows(100), 200))
      .mockReturnValueOnce(page(rows(100, 100)));

    expect(await service.getServiceRequestsForPortal(query)).toHaveLength(200);
    expect(httpService.get).toHaveBeenCalledTimes(2);
  });

  it('falls back to a short page when the count header is missing', async () => {
    httpService.get
      .mockReturnValueOnce(page(rows(100)))
      .mockReturnValueOnce(page(rows(3, 100)));

    expect(await service.getServiceRequestsForPortal(query)).toHaveLength(103);
    expect(httpService.get).toHaveBeenCalledTimes(2);
    expect(mockLogger.warn).toHaveBeenCalled();
  });

  it('returns an empty list when ICM answers 404', async () => {
    const error = new AxiosError('nf');
    error.response = { status: 404, data: {} } as never;
    httpService.get.mockReturnValue(throwError(() => error));

    expect(await service.getServiceRequestsForPortal(query)).toEqual([]);
  });

  it('stops on an empty page even if the reported total is larger', async () => {
    httpService.get
      .mockReturnValueOnce(page(rows(100), 1_000))
      .mockReturnValueOnce(page([]));

    const result = await service.getServiceRequestsForPortal(query);

    expect(httpService.get).toHaveBeenCalledTimes(2);
    expect(result).toHaveLength(100);
  });

  it('queries the contact Case child by type, sub type and status', async () => {
    httpService.get.mockReturnValue(page(rows(1), 1));

    await service.getCasesForPortal({
      contactId: 'c/1',
      caseType: 'Some Type',
      caseSubType: 'Sub',
      activeStatuses: ['Open'],
    });

    expect((httpService.get.mock.calls[0] as [string])[0]).toBe(
      'https://siebel.example.com/ICMContact/ICMContact/c%2F1/Case',
    );
    expect(paramsOf(0).SearchSpec).toBe(
      "([Type]='Some Type' AND [Case Sub Type]='Sub' AND ([Status]='Open'))",
    );
    expect(paramsOf(0).fields).toBeUndefined();
  });

  it('checks the case Contact child by contact, role and end date', async () => {
    httpService.get.mockReturnValue(of({ data: { items: [{ Id: 'c-1' }] } }));

    const result = await service.hasActiveCaseContact(
      'case/1',
      'c-1',
      'Role',
      new Date(2026, 11, 31),
    );

    expect((httpService.get.mock.calls[0] as [string])[0]).toBe(
      'https://siebel.example.com/Cases/Case/case%2F1/Contact',
    );
    expect(paramsOf(0).SearchSpec).toBe(
      "([Id]='c-1' AND [Role]='Role' AND ([End Date] IS NULL OR [End Date]>='01/01/2027'))",
    );
    expect(result).toBe(true);
  });

  it('lists active case contacts with only the fields the portal needs, paging all rows', async () => {
    httpService.get.mockReturnValue(page([{ Id: 'c-1' }, { Id: 'c-2' }], 2));

    const result = await service.getActiveCaseContactsForPortal(
      'case/1',
      new Date(2026, 11, 31),
    );

    expect((httpService.get.mock.calls[0] as [string])[0]).toBe(
      'https://siebel.example.com/Cases/Case/case%2F1/Contact',
    );
    expect(paramsOf(0).SearchSpec).toBe(
      "([End Date] IS NULL OR [End Date]>='01/01/2027')",
    );
    expect(paramsOf(0).fields).toBe(
      'Id,First Name,Last Name,Date of Birth,Age,Relationship,Role,End Date',
    );
    expect(result).toHaveLength(2);
  });

  it('lists active SR contacts from the SR Contact child, empty on 404', async () => {
    httpService.get.mockReturnValueOnce(page([{ Id: 'c-1' }], 1));
    expect(
      await service.getActiveServiceRequestContactsForPortal('sr/1'),
    ).toHaveLength(1);
    expect((httpService.get.mock.calls[0] as [string])[0]).toBe(
      'https://siebel.example.com/ServiceRequest/ServiceRequest/sr%2F1/Contact',
    );

    const error = new AxiosError('nf');
    error.response = { status: 404, data: {} } as never;
    httpService.get.mockReturnValueOnce(throwError(() => error));
    expect(
      await service.getActiveServiceRequestContactsForPortal('sr-2'),
    ).toEqual([]);
  });

  it('checks program eligibility on the contact ICMCYSNProgramsEligibility child', async () => {
    httpService.get.mockReturnValueOnce(
      of({ data: { items: [{ Id: 'e-1' }] } }),
    );
    expect(await service.hasProgramEligibility('c/1', 'CYDB')).toBe(true);
    expect((httpService.get.mock.calls[0] as [string])[0]).toBe(
      'https://siebel.example.com/ICMContact/ICMContact/c%2F1/ICMCYSNProgramsEligibility',
    );
    expect(paramsOf(0).SearchSpec).toBe("([Program Name]='CYDB')");

    httpService.get.mockReturnValueOnce(of({ data: {} }));
    expect(await service.hasProgramEligibility('c-1', 'CYDB')).toBe(false);

    const error = new AxiosError('nf');
    error.response = { status: 404, data: {} } as never;
    httpService.get.mockReturnValueOnce(throwError(() => error));
    expect(await service.hasProgramEligibility('c-1', 'CYDB')).toBe(false);

    await expect(
      service.hasProgramEligibility('c-1', "x' OR '1'='1"),
    ).rejects.toThrow('Unsafe value');
  });

  it('checks a contact link on a case or SR in any role, still honouring the end date', async () => {
    httpService.get.mockReturnValue(of({ data: { items: [{ Id: 'c-1' }] } }));

    expect(
      await service.hasActiveCaseContactLink(
        'case/1',
        'c-1',
        new Date(2026, 11, 31),
      ),
    ).toBe(true);
    expect(
      await service.hasActiveServiceRequestContactLink('sr/1', 'c-1'),
    ).toBe(true);

    expect((httpService.get.mock.calls[0] as [string])[0]).toBe(
      'https://siebel.example.com/Cases/Case/case%2F1/Contact',
    );
    expect(paramsOf(0).SearchSpec).toBe(
      "([Id]='c-1' AND ([End Date] IS NULL OR [End Date]>='01/01/2027'))",
    );
    expect((httpService.get.mock.calls[1] as [string])[0]).toBe(
      'https://siebel.example.com/ServiceRequest/ServiceRequest/sr%2F1/Contact',
    );
  });

  it('lists eligibility ids on the contact', async () => {
    httpService.get.mockReturnValue(page([{ Id: 'e-1' }, { Id: 'e-2' }], 2));

    expect(await service.getEligibilityIdsForPortal('c/1')).toEqual([
      'e-1',
      'e-2',
    ]);
    expect((httpService.get.mock.calls[0] as [string])[0]).toBe(
      'https://siebel.example.com/ICMContact/ICMContact/c%2F1/ICMCYSNProgramsEligibility',
    );
    expect(paramsOf(0).fields).toBe('Id');
  });

  it('queries agreements under an eligibility by status and signatory, returning all fields', async () => {
    httpService.get.mockReturnValue(page([{ Id: 'a-1' }], 1));

    const result = await service.getAgreementsForPortal({
      contactId: 'c/1',
      eligibilityId: 'e/1',
      statusField: 'Agreement Status',
      statusValue: 'In-Progress',
      signatoryField: 'Agreement Signatory Contact Id',
      signatoryContactId: 'u-1',
    });

    expect(result).toEqual([{ Id: 'a-1' }]);
    expect((httpService.get.mock.calls[0] as [string])[0]).toBe(
      'https://siebel.example.com/ICMContact/ICMContact/c%2F1/ICMCYSNProgramsEligibility/e%2F1/ICMCYDBContactEligibilityAgreements',
    );
    expect(paramsOf(0).SearchSpec).toBe(
      "([Agreement Status]='In-Progress' AND [Agreement Signatory Contact Id]='u-1')",
    );
    expect(paramsOf(0).fields).toBeUndefined();
  });

  it('refuses agreement field names or values that could break out of the SearchSpec', async () => {
    const query = {
      contactId: 'c-1',
      eligibilityId: 'e-1',
      statusField: 'Agreement Status',
      statusValue: 'In-Progress',
      signatoryField: 'Agreement Signatory Contact Id',
      signatoryContactId: 'u-1',
    };

    await expect(
      service.getAgreementsForPortal({ ...query, statusField: 'X] OR [Id' }),
    ).rejects.toThrow('Unsafe field name');
    await expect(
      service.getAgreementsForPortal({ ...query, signatoryContactId: "x'" }),
    ).rejects.toThrow('Unsafe value');
    expect(httpService.get).not.toHaveBeenCalled();
  });

  it('lists agreement attachments, optionally by Id and status', async () => {
    httpService.get.mockReturnValue(page([{ Id: 'att-1' }], 1));

    await service.getAgreementAttachments('c-1', 'e-1', 'a/1');
    await service.getAgreementAttachments('c-1', 'e-1', 'a/1', {
      attachmentId: 'att-1',
      statusField: 'Status',
      statusValue: 'Complete',
    });
    await service.getAgreementAttachments('c-1', 'e-1', 'a/1', {
      statusField: 'Status',
      statusValue: 'Complete',
    });

    expect((httpService.get.mock.calls[0] as [string])[0]).toBe(
      'https://siebel.example.com/ICMContact/ICMContact/c-1/ICMCYSNProgramsEligibility/e-1/ICMCYDBContactEligibilityAgreements/a%2F1/ICMCYDBAgreementsAttachments',
    );
    expect(paramsOf(0).SearchSpec).toBeUndefined();
    expect(paramsOf(1).SearchSpec).toBe(
      "([Id]='att-1' AND [Status]='Complete')",
    );
    expect(paramsOf(2).SearchSpec).toBe("([Status]='Complete')");
    await expect(
      service.getAgreementAttachments('c-1', 'e-1', 'a-1', {
        statusField: 'S] OR [Id',
        statusValue: 'Complete',
      }),
    ).rejects.toThrow('Unsafe field name');
  });

  it('fetches an attachment with its inline content, or null on 404', async () => {
    httpService.get.mockReturnValueOnce(
      of({ data: { Id: 'att/1', 'Attachment Id': 'QUJD' } }),
    );
    expect(await service.getAttachmentWithContent('att/1')).toEqual({
      Id: 'att/1',
      'Attachment Id': 'QUJD',
    });
    expect((httpService.get.mock.calls[0] as [string])[0]).toBe(
      'https://siebel.example.com/Attachment/Attachment/att%2F1',
    );
    expect(paramsOf(0).inlineattachment).toBe(true);

    const error = new AxiosError('nf');
    error.response = { status: 404, data: {} } as never;
    httpService.get.mockReturnValueOnce(throwError(() => error));
    expect(await service.getAttachmentWithContent('att-2')).toBeNull();
  });

  it('refuses values that could break out of the SearchSpec', async () => {
    await expect(
      service.getServiceRequestsForPortal({ ...query, srType: "x' OR '1'='1" }),
    ).rejects.toThrow('Unsafe value');
    expect(httpService.get).not.toHaveBeenCalled();
  });

  it('checks the SR contact child by contact, role and end date in the SearchSpec', async () => {
    httpService.get.mockReturnValue(of({ data: { items: [{ Id: 'c-1' }] } }));

    const result = await service.hasActiveServiceRequestContact(
      'sr/1',
      'c-1',
      'Agreement Signatory',
      new Date(2026, 11, 31, 15, 0, 0),
    );

    const [url, options] = httpService.get.mock.calls[0] as [
      string,
      { params: Record<string, string> },
    ];
    expect(url).toBe(
      'https://siebel.example.com/ServiceRequest/ServiceRequest/sr%2F1/Contact',
    );
    expect(options.params.SearchSpec).toBe(
      "([Id]='c-1' AND [Role]='Agreement Signatory' AND ([End Date] IS NULL OR [End Date]>='01/01/2027'))",
    );
    expect(result).toBe(true);
  });

  it('reports no active contact when ICM returns no rows or a 404', async () => {
    httpService.get.mockReturnValueOnce(of({ data: {} }));
    expect(
      await service.hasActiveServiceRequestContact('sr-1', 'c-1', 'Role'),
    ).toBe(false);

    const error = new AxiosError('nf');
    error.response = { status: 404, data: {} } as never;
    httpService.get.mockReturnValueOnce(throwError(() => error));
    expect(
      await service.hasActiveServiceRequestContact('sr-1', 'c-1', 'Role'),
    ).toBe(false);
  });

  it('adds an extra clause to the contact SearchSpec only when given', async () => {
    httpService.get.mockReturnValue(of({ data: {} }));

    await service.getContactByBcscId('did-1');
    await service.getContactByBcscId('did-1', "[Portal Access]='Granted'");

    const specs = httpService.get.mock.calls.map(
      (c) =>
        (c as [string, { params: Record<string, string> }])[1].params
          .SearchSpec,
    );
    expect(specs).toEqual([
      "([ICM BCSC DID] = 'did-1' )",
      "([ICM BCSC DID] = 'did-1' AND [Portal Access]='Granted' )",
    ]);
  });
});
