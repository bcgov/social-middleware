import { DuplicateBcscContactError } from '../../siebel/siebel-api.service';
import { CydbPortalService } from '../cydb-portal.service';

const DID = 'did-1';
const CONTACT = 'c-1';

describe('CydbPortalService', () => {
  const env: Record<string, string> = {};
  const configService = { get: jest.fn((key: string) => env[key]) };
  const siebel = {
    getContactByBcscId: jest.fn(),
    getServiceRequestsForPortal: jest.fn(),
    hasActiveServiceRequestContact: jest.fn(),
    getCasesForPortal: jest.fn(),
    hasActiveCaseContact: jest.fn(),
  };
  const logger = {
    setContext: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };

  const build = () =>
    new CydbPortalService(
      configService as never,
      siebel as never,
      logger as never,
    );

  beforeEach(() => {
    jest.clearAllMocks();
    for (const key of Object.keys(env)) delete env[key];
    env.CYDB_PORTAL_REQUIRE_PORTAL_ACCESS = 'false';
    env.CYDB_PORTAL_SR_TYPE = 'Child Youth Disability Benefit';
    env.CYDB_PORTAL_SR_ACTIVE_STATUSES = 'Open';
    env.CYDB_PORTAL_CASE_TYPE = 'CYSN Programs';
    env.CYDB_PORTAL_CASE_ACTIVE_STATUSES = 'Open';
    env.CYDB_PORTAL_ROLE = 'Agreement Signatory';
    env.CYDB_PORTAL_ACCESS_VALUE = 'Granted';
    siebel.getContactByBcscId.mockResolvedValue({ Id: CONTACT });
    siebel.getServiceRequestsForPortal.mockResolvedValue([{ Id: 'sr-1' }]);
    siebel.hasActiveServiceRequestContact.mockResolvedValue(true);
    siebel.getCasesForPortal.mockResolvedValue([{ Id: 'case-1' }]);
    siebel.hasActiveCaseContact.mockResolvedValue(true);
  });

  it('returns the SRs found by the query where the user is an active signatory', async () => {
    const result = await build().getServiceRequests(DID);

    expect(result).toEqual([{ Id: 'sr-1' }]);
    expect(siebel.getContactByBcscId).toHaveBeenCalledWith(DID, undefined);
    expect(siebel.getServiceRequestsForPortal).toHaveBeenCalledWith({
      contactId: CONTACT,
      srType: 'Child Youth Disability Benefit',
      srSubType: undefined,
      activeStatuses: ['Open'],
    });
    expect(siebel.hasActiveServiceRequestContact).toHaveBeenCalledWith(
      'sr-1',
      CONTACT,
      'Agreement Signatory',
    );
  });

  it('keeps only the SRs where the signatory check passes', async () => {
    siebel.getServiceRequestsForPortal.mockResolvedValue([
      { Id: 'sr-a' },
      { Id: 'sr-b' },
      { Id: 'sr-c' },
    ]);
    siebel.hasActiveServiceRequestContact.mockImplementation((id: string) =>
      Promise.resolve(id !== 'sr-b'),
    );

    const result = await build().getServiceRequests(DID);

    expect(result.map((r) => r.Id)).toEqual(['sr-a', 'sr-c']);
  });

  it('returns nothing when no contact matches or the DID is duplicated', async () => {
    siebel.getContactByBcscId.mockResolvedValue(null);
    expect(await build().getServiceRequests(DID)).toEqual([]);

    siebel.getContactByBcscId.mockRejectedValue(
      new DuplicateBcscContactError(DID, ['a', 'b']),
    );
    expect(await build().getServiceRequests(DID)).toEqual([]);
    expect(siebel.getServiceRequestsForPortal).not.toHaveBeenCalled();
  });

  it('returns nothing for a DID that is unsafe in a SearchSpec', async () => {
    expect(await build().getServiceRequests("x' OR '1'='1")).toEqual([]);
    expect(siebel.getContactByBcscId).not.toHaveBeenCalled();
  });

  describe('Portal Access', () => {
    it('is part of the contact SearchSpec by default', async () => {
      delete env.CYDB_PORTAL_REQUIRE_PORTAL_ACCESS;
      env.CYDB_PORTAL_ACCESS_FIELD = 'Portal Access';

      await build().getServiceRequests(DID);

      expect(siebel.getContactByBcscId).toHaveBeenCalledWith(
        DID,
        "[Portal Access]='Granted'",
      );
    });

    it('uses the configured field and value', async () => {
      delete env.CYDB_PORTAL_REQUIRE_PORTAL_ACCESS;
      env.CYDB_PORTAL_ACCESS_FIELD = 'Access';
      env.CYDB_PORTAL_ACCESS_VALUE = 'Yes';

      await build().getServiceRequests(DID);

      expect(siebel.getContactByBcscId).toHaveBeenCalledWith(
        DID,
        "[Access]='Yes'",
      );
    });

    it('denies everything when required but no field name is configured', async () => {
      delete env.CYDB_PORTAL_REQUIRE_PORTAL_ACCESS;
      delete env.CYDB_PORTAL_ACCESS_FIELD;

      expect(await build().getServiceRequests(DID)).toEqual([]);
      expect(siebel.getContactByBcscId).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalled();
    });

    it('is left out only when explicitly turned off', async () => {
      env.CYDB_PORTAL_ACCESS_FIELD = 'Portal Access';
      await build().getServiceRequests(DID);
      expect(siebel.getContactByBcscId).toHaveBeenLastCalledWith(
        DID,
        undefined,
      );

      env.CYDB_PORTAL_REQUIRE_PORTAL_ACCESS = 'nope';
      await build().getServiceRequests(DID);
      expect(siebel.getContactByBcscId).toHaveBeenLastCalledWith(
        DID,
        "[Portal Access]='Granted'",
      );
    });
  });

  it.each([
    'CYDB_PORTAL_SR_TYPE',
    'CYDB_PORTAL_SR_ACTIVE_STATUSES',
    'CYDB_PORTAL_ROLE',
  ])('returns nothing without querying ICM when %s is unset', async (key) => {
    delete env[key];

    expect(await build().getServiceRequests(DID)).toEqual([]);
    expect(siebel.getContactByBcscId).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalled();
  });

  it('reads the SR type, sub type, statuses and role from configuration', async () => {
    env.CYDB_PORTAL_SR_TYPE = 'Other Type';
    env.CYDB_PORTAL_SR_SUB_TYPE = 'Sub';
    env.CYDB_PORTAL_SR_ACTIVE_STATUSES = 'Open, In Progress';
    env.CYDB_PORTAL_ROLE = 'Signer';

    await build().getServiceRequests(DID);

    expect(siebel.getServiceRequestsForPortal).toHaveBeenCalledWith({
      contactId: CONTACT,
      srType: 'Other Type',
      srSubType: 'Sub',
      activeStatuses: ['Open', 'In Progress'],
    });
    expect(siebel.hasActiveServiceRequestContact).toHaveBeenCalledWith(
      'sr-1',
      CONTACT,
      'Signer',
    );
  });

  describe('cases', () => {
    it('returns cases found through the contact where the user is an active signatory', async () => {
      siebel.getCasesForPortal.mockResolvedValue([
        { Id: 'case-a' },
        { Id: 'case-b' },
      ]);
      siebel.hasActiveCaseContact.mockImplementation((id: string) =>
        Promise.resolve(id === 'case-a'),
      );

      const result = await build().getCases(DID);

      expect(result).toEqual([{ Id: 'case-a' }]);
      expect(siebel.getCasesForPortal).toHaveBeenCalledWith({
        contactId: CONTACT,
        caseType: 'CYSN Programs',
        caseSubType: undefined,
        activeStatuses: ['Open'],
      });
      expect(siebel.hasActiveCaseContact).toHaveBeenCalledWith(
        'case-a',
        CONTACT,
        'Agreement Signatory',
      );
    });

    it.each(['CYDB_PORTAL_CASE_TYPE', 'CYDB_PORTAL_CASE_ACTIVE_STATUSES'])(
      'returns nothing when %s is unset, without affecting service requests',
      async (key) => {
        delete env[key];
        const service = build();

        expect(await service.getCases(DID)).toEqual([]);
        expect(siebel.getCasesForPortal).not.toHaveBeenCalled();
        expect(await service.getServiceRequests(DID)).toHaveLength(1);
      },
    );
  });
});
