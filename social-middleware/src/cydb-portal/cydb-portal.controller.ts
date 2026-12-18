import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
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
/**
 * Passes ICM's own status code and message through, since they can be
 * esoteric. Falls back to 502 when ICM gave no usable HTTP status.
 */
function toUpstreamException(error: SiebelApiError): HttpException {
  const status =
    error.status !== undefined && error.status >= 400 && error.status <= 599
      ? error.status
      : HttpStatus.BAD_GATEWAY;
  return new HttpException(
    { statusCode: status, error: 'Siebel API error', message: error.message },
    status,
  );
}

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
        throw toUpstreamException(error);
      }
      throw error;
    }
  }

  @Get('cases')
  @ApiOperation({
    summary: 'Active cases where the signed-in user is an Agreement Signatory',
  })
  async getCases(@Req() req: CydbAuthenticatedRequest) {
    try {
      // TODO: all case fields are returned for now; narrow before real users
      const cases = await this.portalService.getCases(req.cydbUser!.sub);
      return { cases };
    } catch (error) {
      if (error instanceof SiebelApiError) {
        this.logger.error({ err: error }, 'Portal case lookup failed upstream');
        throw toUpstreamException(error);
      }
      throw error;
    }
  }

  @Get('contacts')
  @ApiOperation({
    summary:
      'Contacts (other than the signed-in user) on the cases and service requests where the user is an Agreement Signatory',
  })
  async getContacts(@Req() req: CydbAuthenticatedRequest) {
    try {
      const contacts = await this.portalService.getContacts(req.cydbUser!.sub);
      return { contacts };
    } catch (error) {
      if (error instanceof SiebelApiError) {
        this.logger.error(
          { err: error },
          'Portal contact lookup failed upstream',
        );
        throw toUpstreamException(error);
      }
      throw error;
    }
  }
}
