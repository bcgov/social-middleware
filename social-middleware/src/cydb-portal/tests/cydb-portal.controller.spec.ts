import { HttpException, StreamableFile } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { SiebelApiError } from '../../siebel/siebel-api.service';
import { CydbSessionGuard } from '../../cydb-auth/cydb-session.guard';
import { CydbPortalController } from '../cydb-portal.controller';

describe('CydbPortalController', () => {
  const portalService = {
    getServiceRequests: jest.fn(),
    getCases: jest.fn(),
    getContacts: jest.fn(),
    getAgreements: jest.fn(),
    getAgreementAttachments: jest.fn(),
    getAgreementAttachmentFile: jest.fn(),
  };
  const logger = { setContext: jest.fn(), error: jest.fn() };
  const controller = new CydbPortalController(
    portalService as never,
    logger as never,
  );
  const req = { cydbUser: { sub: 'did-1' } } as never;

  beforeEach(() => jest.clearAllMocks());

  it('is protected by the portal session guard', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      CydbPortalController,
    ) as unknown[];
    expect(guards).toContain(CydbSessionGuard);
  });

  it('looks records up with the BCSC ID from the session only', async () => {
    portalService.getServiceRequests.mockResolvedValue([{ Id: 'sr-1' }]);

    expect(await controller.getServiceRequests(req)).toEqual({
      serviceRequests: [{ Id: 'sr-1' }],
    });
    expect(portalService.getServiceRequests).toHaveBeenCalledWith('did-1');
  });

  it('returns the ICM status and message when a request fails', async () => {
    portalService.getServiceRequests.mockRejectedValue(
      new SiebelApiError('SBL-DAT-00500: Some esoteric message', 422),
    );

    const error = await controller
      .getServiceRequests(req)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(422);
    expect((error as HttpException).getResponse()).toEqual({
      statusCode: 422,
      error: 'Siebel API error',
      message: 'SBL-DAT-00500: Some esoteric message',
    });
  });

  it('falls back to 502 when ICM gave no HTTP status', async () => {
    portalService.getServiceRequests.mockRejectedValue(
      new SiebelApiError('no response'),
    );

    const error = await controller
      .getServiceRequests(req)
      .catch((e: unknown) => e);

    expect((error as HttpException).getStatus()).toBe(502);
  });

  it('returns contacts for the session BCSC ID and passes ICM errors through', async () => {
    portalService.getContacts.mockResolvedValue([{ contactId: 'c-1' }]);
    expect(await controller.getContacts(req)).toEqual({
      contacts: [{ contactId: 'c-1' }],
    });
    expect(portalService.getContacts).toHaveBeenCalledWith('did-1');

    portalService.getContacts.mockRejectedValue(
      new SiebelApiError('boom', 403),
    );
    const error = await controller.getContacts(req).catch((e: unknown) => e);
    expect((error as HttpException).getStatus()).toBe(403);
  });

  it('returns agreements for the session BCSC ID and the contact from the path', async () => {
    portalService.getAgreements.mockResolvedValue([{ Id: 'a-1' }]);
    expect(await controller.getAgreements(req, 'kid-1')).toEqual({
      agreements: [{ Id: 'a-1' }],
    });
    expect(portalService.getAgreements).toHaveBeenCalledWith('did-1', 'kid-1');

    portalService.getAgreements.mockRejectedValue(
      new SiebelApiError('boom', 422),
    );
    const error = await controller
      .getAgreements(req, 'kid-1')
      .catch((e: unknown) => e);
    expect((error as HttpException).getStatus()).toBe(422);
  });

  it('returns attachments for the session BCSC ID and the contact from the path', async () => {
    const grouped = [
      { agreementId: 'a-1', ICMCYDBAgreementsAttachments: [{ Id: 'att-1' }] },
    ];
    portalService.getAgreementAttachments.mockResolvedValue(grouped);
    expect(await controller.getAgreementAttachments(req, 'kid-1')).toEqual({
      agreements: grouped,
    });
    expect(portalService.getAgreementAttachments).toHaveBeenCalledWith(
      'did-1',
      'kid-1',
    );

    portalService.getAgreementAttachments.mockRejectedValue(
      new SiebelApiError('boom', 422),
    );
    const error = await controller
      .getAgreementAttachments(req, 'kid-1')
      .catch((e: unknown) => e);
    expect((error as HttpException).getStatus()).toBe(422);
  });

  it('streams an attachment with a safe file name and its content type', async () => {
    portalService.getAgreementAttachmentFile.mockResolvedValue({
      fileName: 'Form 5B8/SCFM"',
      fileExt: 'pdf',
      content: Buffer.from('hello'),
    });

    const result = await controller.downloadAgreementAttachment(
      req,
      'kid-1',
      'a-1',
      'att-1',
    );

    expect(result).toBeInstanceOf(StreamableFile);
    expect(result.getHeaders()).toEqual({
      type: 'application/pdf',
      disposition: 'attachment; filename="Form_5B8_SCFM_.pdf"',
      length: 5,
    });
    expect(portalService.getAgreementAttachmentFile).toHaveBeenCalledWith(
      'did-1',
      'kid-1',
      'a-1',
      'att-1',
    );
  });

  it('falls back to a generic content type and does not double the extension', async () => {
    portalService.getAgreementAttachmentFile.mockResolvedValue({
      fileName: 'letter.xyz',
      fileExt: 'xyz',
      content: Buffer.from('a'),
    });

    const result = await controller.downloadAgreementAttachment(
      req,
      'kid-1',
      'a-1',
      'att-1',
    );

    expect(result.getHeaders()).toMatchObject({
      type: 'application/octet-stream',
      disposition: 'attachment; filename="letter.xyz"',
    });
  });

  it('returns cases for the session BCSC ID and passes ICM errors through', async () => {
    portalService.getCases.mockResolvedValue([{ Id: 'case-1' }]);
    expect(await controller.getCases(req)).toEqual({
      cases: [{ Id: 'case-1' }],
    });
    expect(portalService.getCases).toHaveBeenCalledWith('did-1');

    portalService.getCases.mockRejectedValue(new SiebelApiError('boom', 403));
    const error = await controller.getCases(req).catch((e: unknown) => e);
    expect((error as HttpException).getStatus()).toBe(403);
    expect((error as HttpException).getResponse()).toMatchObject({
      message: 'boom',
    });
  });
});
