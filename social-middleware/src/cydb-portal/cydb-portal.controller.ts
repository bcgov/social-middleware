import {
  BadGatewayException,
  Controller,
  Get,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PinoLogger } from 'nestjs-pino';
import {
  CydbAuthenticatedRequest,
  CydbSessionGuard,
} from '../cydb-auth/cydb-session.guard';
import { SiebelApiError } from '../siebel/siebel-api.service';
import { CydbPortalService } from './cydb-portal.service';

/**
 * Case access for the separate portal. Independent of the caregiver
 * controllers: only the portal session cookie is accepted, and the BCSC ID
 * always comes from that session, never from the request.
 */
@ApiTags('CYDB Portal')
@Controller('cydb/portal')
@UseGuards(CydbSessionGuard)
export class CydbPortalController {
  constructor(
    private readonly portalService: CydbPortalService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CydbPortalController.name);
  }

  @Get('service-requests')
  @ApiOperation({
    summary:
      'Active Child Youth Disability Benefit SRs where the signed-in user is an Agreement Signatory',
  })
  async getServiceRequests(@Req() req: CydbAuthenticatedRequest) {
    try {
      // TODO: all SR fields are returned for now; narrow before real users
      const serviceRequests = await this.portalService.getServiceRequests(
        req.cydbUser!.sub,
      );
      return { serviceRequests };
    } catch (error) {
      if (error instanceof SiebelApiError) {
        this.logger.error({ err: error }, 'Portal SR lookup failed upstream');
        throw new BadGatewayException('ICM request failed');
      }
      throw error;
    }
  }
}
