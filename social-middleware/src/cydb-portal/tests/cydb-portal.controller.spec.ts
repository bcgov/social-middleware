import { BadGatewayException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { SiebelApiError } from '../../siebel/siebel-api.service';
import { CydbSessionGuard } from '../../cydb-auth/cydb-session.guard';
import { CydbPortalController } from '../cydb-portal.controller';

describe('CydbPortalController', () => {
  const portalService = { getServiceRequests: jest.fn() };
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

  it('maps an ICM failure to a 502', async () => {
    portalService.getServiceRequests.mockRejectedValue(
      new SiebelApiError('boom', 500),
    );

    await expect(controller.getServiceRequests(req)).rejects.toBeInstanceOf(
      BadGatewayException,
    );
  });
});
