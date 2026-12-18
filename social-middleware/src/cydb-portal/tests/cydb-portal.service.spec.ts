import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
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
    getActiveCaseContactsForPortal: jest.fn(),
    getActiveServiceRequestContactsForPortal: jest.fn(),
    hasProgramEligibility: jest.fn(),
    hasActiveCaseContactLink: jest.fn(),
    hasActiveServiceRequestContactLink: jest.fn(),
    getEligibilityIdsForPortal: jest.fn(),
    getAgreementsForPortal: jest.fn(),
    getAgreementAttachments: jest.fn(),
    getAttachmentWithContent: jest.fn(),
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
    env.CYDB_PORTAL_AGREEMENT_STATUS_FIELD = 'Agreement Status';
    env.CYDB_PORTAL_AGREEMENT_STATUS_VALUE = 'In-Progress';
    env.CYDB_PORTAL_AGREEMENT_SIGNATORY_FIELD =
      'Agreement Signatory Contact Id';
    env.CYDB_PORTAL_AGREEMENT_COMPLETE_STATUS_VALUE = 'Complete';
    env.CYDB_PORTAL_ATTACHMENT_STATUS_FIELD = 'Status';
    env.CYDB_PORTAL_ATTACHMENT_STATUS_VALUE = 'Complete';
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

  describe('contacts', () => {
    const contact = (id: string, extra: Record<string, string> = {}) => ({
      Id: id,
      'First Name': `F-${id}`,
      'Last Name': `L-${id}`,
      'Date of Birth': '07/11/2006',
      Age: '20',
      Relationship: 'Daughter',
      Role: '',
      ...extra,
    });

    beforeEach(() => {
      siebel.getCasesForPortal.mockResolvedValue([
        { Id: 'case-1', 'Case Num': '1-100', 'Key Player Id': 'kid-1' },
      ]);
      siebel.getServiceRequestsForPortal.mockResolvedValue([
        { Id: 'sr-1', 'Service Request Number': '1-200' },
      ]);
      siebel.getActiveCaseContactsForPortal.mockResolvedValue([
        contact(CONTACT, { Role: 'Agreement Signatory' }),
        contact('kid-1'),
        contact('sib-1'),
        contact('parent-2', { Role: 'Agreement Signatory' }),
      ]);
      siebel.getActiveServiceRequestContactsForPortal.mockResolvedValue([
        contact('kid-1'),
        contact('kid-2'),
      ]);
      siebel.hasProgramEligibility.mockResolvedValue(true);
    });

    it('merges contacts across cases and SRs, leaves out the user and keeps other signatories', async () => {
      const result = await build().getContacts(DID);

      expect(result.map((c) => c.contactId)).toEqual([
        'kid-1',
        'sib-1',
        'parent-2',
        'kid-2',
      ]);
      expect(result[0]).toEqual({
        contactId: 'kid-1',
        firstName: 'F-kid-1',
        lastName: 'L-kid-1',
        dateOfBirth: '07/11/2006',
        age: '20',
        relationship: 'Daughter',
        role: '',
        keyPlayer: true,
        cases: [{ id: 'case-1', caseNum: '1-100' }],
        serviceRequests: [{ id: 'sr-1', srNum: '1-200' }],
      });
      expect(result[1].keyPlayer).toBe(false);
      expect(siebel.getActiveCaseContactsForPortal).toHaveBeenCalledWith(
        'case-1',
      );
      expect(siebel.hasProgramEligibility).not.toHaveBeenCalled();
    });

    it('only uses cases and SRs where the user is an active signatory', async () => {
      siebel.hasActiveCaseContact.mockResolvedValue(false);

      const result = await build().getContacts(DID);

      expect(result.map((c) => c.contactId)).toEqual(['kid-1', 'kid-2']);
      expect(siebel.getActiveCaseContactsForPortal).not.toHaveBeenCalled();
    });

    it('still lists contacts from SRs when the case settings are unset', async () => {
      delete env.CYDB_PORTAL_CASE_TYPE;

      const result = await build().getContacts(DID);

      expect(result.map((c) => c.contactId)).toEqual(['kid-1', 'kid-2']);
      expect(siebel.getCasesForPortal).not.toHaveBeenCalled();
    });

    it('returns nothing without querying ICM when neither kind is configured', async () => {
      delete env.CYDB_PORTAL_ROLE;

      expect(await build().getContacts(DID)).toEqual([]);
      expect(siebel.getContactByBcscId).not.toHaveBeenCalled();
    });

    it('returns nothing when no ICM contact matches the user', async () => {
      siebel.getContactByBcscId.mockResolvedValue(null);

      expect(await build().getContacts(DID)).toEqual([]);
      expect(siebel.getCasesForPortal).not.toHaveBeenCalled();
    });

    describe('eligibility filter', () => {
      it('keeps only contacts with an eligibility in the program when on', async () => {
        env.CYDB_PORTAL_FILTER_CONTACTS_BY_ELIGIBILITY = 'true';
        env.CYDB_PORTAL_ELIGIBILITY_PROGRAM_NAME = 'CYDB';
        siebel.hasProgramEligibility.mockImplementation((id: string) =>
          Promise.resolve(id === 'kid-1' || id === 'kid-2'),
        );

        const result = await build().getContacts(DID);

        expect(result.map((c) => c.contactId)).toEqual(['kid-1', 'kid-2']);
        expect(siebel.hasProgramEligibility).toHaveBeenCalledWith(
          'sib-1',
          'CYDB',
        );
      });

      it('is off unless explicitly set to true', async () => {
        env.CYDB_PORTAL_FILTER_CONTACTS_BY_ELIGIBILITY = 'yes';
        env.CYDB_PORTAL_ELIGIBILITY_PROGRAM_NAME = 'CYDB';

        await build().getContacts(DID);

        expect(siebel.hasProgramEligibility).not.toHaveBeenCalled();
      });

      it('returns nothing when on without a program name', async () => {
        env.CYDB_PORTAL_FILTER_CONTACTS_BY_ELIGIBILITY = 'true';

        expect(await build().getContacts(DID)).toEqual([]);
        expect(siebel.getContactByBcscId).not.toHaveBeenCalled();
        expect(logger.error).toHaveBeenCalled();
      });
    });
  });

  describe('agreements', () => {
    const CHILD = 'kid-1';
    const agreement = (id: string, status: string, signatory: string) => ({
      Id: id,
      'Agreement Status': status,
      'Agreement Signatory Contact Id': signatory,
    });
    const attachment = (id: string, status = 'Complete') => ({
      Id: id,
      Status: status,
    });

    beforeEach(() => {
      siebel.getCasesForPortal.mockResolvedValue([{ Id: 'case-1' }]);
      siebel.getServiceRequestsForPortal.mockResolvedValue([{ Id: 'sr-1' }]);
      siebel.hasActiveCaseContactLink.mockResolvedValue(true);
      siebel.hasActiveServiceRequestContactLink.mockResolvedValue(false);
      siebel.getEligibilityIdsForPortal.mockResolvedValue(['e-1', 'e-2']);
      siebel.getAgreementsForPortal.mockImplementation(
        (query: {
          eligibilityId: string;
          statusValue: string;
          signatoryContactId: string;
        }) =>
          Promise.resolve(
            query.eligibilityId === 'e-1'
              ? ['a-1', 'a-2'].map((id) =>
                  agreement(id, query.statusValue, query.signatoryContactId),
                )
              : [],
          ),
      );
      siebel.getAgreementAttachments.mockImplementation(
        (_c: string, _e: string, agreementId: string) =>
          Promise.resolve([attachment(`att-${agreementId}`)]),
      );
    });

    it('returns the in-progress agreements the user signs, without attachments', async () => {
      const result = await build().getAgreements(DID, CHILD);

      expect(result).toEqual([
        agreement('a-1', 'In-Progress', CONTACT),
        agreement('a-2', 'In-Progress', CONTACT),
      ]);

      // ICM ignoring the status and signatory filters must not leak rows
      siebel.getAgreementsForPortal
        .mockResolvedValueOnce([
          agreement('ok', 'In-Progress', CONTACT),
          agreement('other-status', 'Complete', CONTACT),
          agreement('other-signatory', 'In-Progress', 'someone-else'),
          { Id: 'no-fields' },
        ])
        .mockResolvedValue([]);
      const filtered = await build().getAgreements(DID, CHILD);
      expect(filtered.map((a) => a.Id)).toEqual(['ok']);
      expect(siebel.hasActiveCaseContactLink).toHaveBeenCalledWith(
        'case-1',
        CHILD,
      );
      expect(siebel.getEligibilityIdsForPortal).toHaveBeenCalledWith(CHILD);
      expect(siebel.getAgreementsForPortal).toHaveBeenCalledWith({
        contactId: CHILD,
        eligibilityId: 'e-1',
        statusField: 'Agreement Status',
        statusValue: 'In-Progress',
        signatoryField: 'Agreement Signatory Contact Id',
        signatoryContactId: CONTACT,
      });
      expect(siebel.getAgreementAttachments).not.toHaveBeenCalled();
      expect(siebel.hasActiveServiceRequestContactLink).not.toHaveBeenCalled();
    });

    it('falls back to service requests when the contact is not on a case', async () => {
      siebel.hasActiveCaseContactLink.mockResolvedValue(false);
      siebel.hasActiveServiceRequestContactLink.mockResolvedValue(true);

      expect(await build().getAgreements(DID, CHILD)).toHaveLength(2);
      expect(siebel.hasActiveServiceRequestContactLink).toHaveBeenCalledWith(
        'sr-1',
        CHILD,
      );
    });

    it('works from service requests alone when the case settings are unset', async () => {
      delete env.CYDB_PORTAL_CASE_TYPE;
      siebel.hasActiveServiceRequestContactLink.mockResolvedValue(true);

      expect(await build().getAgreements(DID, CHILD)).toHaveLength(2);
      expect(siebel.getCasesForPortal).not.toHaveBeenCalled();
    });

    it('is forbidden, without reading agreements, for a contact on none of the user records', async () => {
      siebel.hasActiveCaseContactLink.mockResolvedValue(false);
      siebel.hasActiveServiceRequestContactLink.mockResolvedValue(false);

      await expect(build().getAgreements(DID, CHILD)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(siebel.getEligibilityIdsForPortal).not.toHaveBeenCalled();
    });

    it('is forbidden when the user has no ICM contact', async () => {
      siebel.getContactByBcscId.mockResolvedValue(null);

      await expect(build().getAgreements(DID, CHILD)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('rejects a malformed contact id before calling ICM', async () => {
      await expect(
        build().getAgreements(DID, "x' OR '1'='1"),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(siebel.getContactByBcscId).not.toHaveBeenCalled();
    });

    it.each([
      'CYDB_PORTAL_AGREEMENT_STATUS_FIELD',
      'CYDB_PORTAL_AGREEMENT_STATUS_VALUE',
      'CYDB_PORTAL_AGREEMENT_SIGNATORY_FIELD',
    ])('returns nothing without querying ICM when %s is unset', async (key) => {
      delete env[key];

      expect(await build().getAgreements(DID, CHILD)).toEqual([]);
      expect(siebel.getContactByBcscId).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalled();
    });

    it('returns nothing when neither cases nor service requests can verify access', async () => {
      delete env.CYDB_PORTAL_CASE_TYPE;
      delete env.CYDB_PORTAL_SR_TYPE;

      expect(await build().getAgreements(DID, CHILD)).toEqual([]);
      expect(siebel.getContactByBcscId).not.toHaveBeenCalled();
    });

    describe('attachment list', () => {
      it('lists complete attachments of complete agreements, grouped per agreement', async () => {
        const result = await build().getAgreementAttachments(DID, CHILD);

        expect(result).toEqual([
          {
            agreementId: 'a-1',
            ICMCYDBAgreementsAttachments: [attachment('att-a-1')],
          },
          {
            agreementId: 'a-2',
            ICMCYDBAgreementsAttachments: [attachment('att-a-2')],
          },
        ]);
        expect(siebel.getAgreementsForPortal).toHaveBeenCalledWith(
          expect.objectContaining({
            eligibilityId: 'e-1',
            statusValue: 'Complete',
            signatoryContactId: CONTACT,
          }),
        );
        expect(siebel.getAgreementAttachments).toHaveBeenCalledWith(
          CHILD,
          'e-1',
          'a-1',
          { statusField: 'Status', statusValue: 'Complete' },
        );
      });

      it('leaves out agreements that have no complete attachment', async () => {
        siebel.getAgreementAttachments.mockImplementation(
          (_c: string, _e: string, agreementId: string) =>
            Promise.resolve(
              agreementId === 'a-1' ? [attachment('att-a-1')] : [],
            ),
        );

        expect(await build().getAgreementAttachments(DID, CHILD)).toEqual([
          {
            agreementId: 'a-1',
            ICMCYDBAgreementsAttachments: [attachment('att-a-1')],
          },
        ]);
      });

      it('re-checks the statuses in code when ICM ignores the filters', async () => {
        siebel.getAgreementsForPortal.mockImplementation(
          ({ eligibilityId }: { eligibilityId: string }) =>
            Promise.resolve(
              eligibilityId === 'e-1'
                ? [
                    agreement('a-1', 'Complete', CONTACT),
                    agreement('a-2', 'In-Progress', CONTACT),
                    agreement('a-3', 'Complete', 'someone-else'),
                  ]
                : [],
            ),
        );
        siebel.getAgreementAttachments.mockResolvedValue([
          attachment('att-ok'),
          attachment('att-draft', 'In Progress'),
          { Id: 'att-no-status' },
        ]);

        expect(await build().getAgreementAttachments(DID, CHILD)).toEqual([
          {
            agreementId: 'a-1',
            ICMCYDBAgreementsAttachments: [attachment('att-ok')],
          },
        ]);
      });

      it('is forbidden for a contact the user has no access to', async () => {
        siebel.hasActiveCaseContactLink.mockResolvedValue(false);

        await expect(
          build().getAgreementAttachments(DID, CHILD),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(siebel.getAgreementsForPortal).not.toHaveBeenCalled();
      });

      it('rejects a malformed contact id before calling ICM', async () => {
        await expect(
          build().getAgreementAttachments(DID, "x' OR '1'='1"),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(siebel.getContactByBcscId).not.toHaveBeenCalled();
      });

      it.each([
        'CYDB_PORTAL_AGREEMENT_STATUS_FIELD',
        'CYDB_PORTAL_AGREEMENT_SIGNATORY_FIELD',
        'CYDB_PORTAL_AGREEMENT_COMPLETE_STATUS_VALUE',
        'CYDB_PORTAL_ATTACHMENT_STATUS_FIELD',
        'CYDB_PORTAL_ATTACHMENT_STATUS_VALUE',
      ])(
        'returns nothing without querying ICM when %s is unset',
        async (key) => {
          delete env[key];

          expect(await build().getAgreementAttachments(DID, CHILD)).toEqual([]);
          expect(siebel.getContactByBcscId).not.toHaveBeenCalled();
        },
      );

      it('does not depend on the in-progress status value', async () => {
        delete env.CYDB_PORTAL_AGREEMENT_STATUS_VALUE;

        expect(await build().getAgreementAttachments(DID, CHILD)).toHaveLength(
          2,
        );
      });
    });

    describe('attachment file', () => {
      const download = (attachmentId = 'att-a-1') =>
        build().getAgreementAttachmentFile(DID, CHILD, 'a-1', attachmentId);

      beforeEach(() => {
        siebel.getAgreementAttachments.mockResolvedValue([
          attachment('att-a-1'),
        ]);
        siebel.getAttachmentWithContent.mockResolvedValue({
          Id: 'att-a-1',
          'Contact Agreement Id': 'a-1',
          FileName: 'Form_5B8SCFM',
          FileExt: 'PDF',
          'Attachment Id': Buffer.from('hello').toString('base64'),
        });
      });

      it('returns the decoded file after confirming the attachment is under the agreement', async () => {
        const file = await download();

        expect(file.fileName).toBe('Form_5B8SCFM');
        expect(file.fileExt).toBe('pdf');
        expect(file.content.toString()).toBe('hello');
        expect(siebel.getAgreementsForPortal).toHaveBeenCalledWith(
          expect.objectContaining({ statusValue: 'Complete' }),
        );
        expect(siebel.getAgreementAttachments).toHaveBeenCalledWith(
          CHILD,
          'e-1',
          'a-1',
          {
            attachmentId: 'att-a-1',
            statusField: 'Status',
            statusValue: 'Complete',
          },
        );
        expect(siebel.getAttachmentWithContent).toHaveBeenCalledWith('att-a-1');
      });

      it('is a 404 when the attachment settings are unset', async () => {
        delete env.CYDB_PORTAL_ATTACHMENT_STATUS_VALUE;

        await expect(download()).rejects.toBeInstanceOf(NotFoundException);
        expect(siebel.getContactByBcscId).not.toHaveBeenCalled();
      });

      it('is a 404 for an agreement the user may not see', async () => {
        await expect(
          build().getAgreementAttachmentFile(DID, CHILD, 'other', 'att-a-1'),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(siebel.getAttachmentWithContent).not.toHaveBeenCalled();
      });

      it('is a 404 for an attachment that is not under the agreement', async () => {
        siebel.getAgreementAttachments.mockResolvedValue([]);

        await expect(download('att-other')).rejects.toBeInstanceOf(
          NotFoundException,
        );
        expect(siebel.getAttachmentWithContent).not.toHaveBeenCalled();
      });

      it('is a 404 when ICM returns the attachment despite a different status', async () => {
        siebel.getAgreementAttachments.mockResolvedValue([
          attachment('att-a-1', 'In Progress'),
        ]);

        await expect(download()).rejects.toBeInstanceOf(NotFoundException);
        expect(siebel.getAttachmentWithContent).not.toHaveBeenCalled();
      });

      it('is a 404 when the attachment record names a different agreement', async () => {
        siebel.getAttachmentWithContent.mockResolvedValue({
          'Contact Agreement Id': 'a-9',
          'Attachment Id': 'QUJD',
        });

        await expect(download()).rejects.toBeInstanceOf(NotFoundException);
      });

      it('is a 502 when ICM returns a link instead of the content', async () => {
        siebel.getAttachmentWithContent.mockResolvedValue({
          'Contact Agreement Id': 'a-1',
          'Attachment Id':
            'https://icm.example.com/data/Attachment/Attachment/att-a-1',
        });

        await expect(download()).rejects.toBeInstanceOf(BadGatewayException);
      });

      it('is forbidden for a contact the user has no access to', async () => {
        siebel.hasActiveCaseContactLink.mockResolvedValue(false);

        await expect(download()).rejects.toBeInstanceOf(ForbiddenException);
      });
    });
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
