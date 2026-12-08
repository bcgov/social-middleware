import {
  Controller,
  Get,
  Inject,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { AgencySessionService } from './agency-session.service';
import {
  AGENCY_AUTH_STRATEGY,
  AgencyAuthStrategy,
} from './strategies/agency-auth-strategy.interface';
import { Request, Response } from 'express';

@ApiTags('Agency Authentication')
@Controller('auth/agency')
export class AgencyAuthController {
  constructor(
    @Inject(AGENCY_AUTH_STRATEGY)
    private readonly strategy: AgencyAuthStrategy,
    private readonly session: AgencySessionService,
  ) {}

  @Get('status')
  @ApiOperation({ summary: 'Current agency session' })
  @ApiResponse({ status: 200, description: 'Signed in' })
  @ApiResponse({ status: 401, description: 'No agency session' })
  async status(@Req() req: Request) {
    const session = await this.session.read(req);
    if (!session) {
      throw new UnauthorizedException({ error: 'Not authenticated' });
    }
    return {
      user: {
        name: session.name,
        businessName: session.businessName,
        email: session.email,
      },
      expiresAt: session.exp * 1000,
    };
  }
  @Get('logout')
  @ApiOperation({ summary: 'End the agency session and sign out of CSS' })
  @ApiResponse({
    status: 302,
    description: 'Redirect to CSS logout, then /agency',
  })
  logout(@Req() req: Request, @Res() res: Response): Promise<void> {
    return this.strategy.handleLogout(req, res);
  }

  @Get('login')
  @ApiOperation({
    summary: 'Start Business BCeID login (or receive Kong X-Userinfo)',
  })
  @ApiResponse({
    status: 302,
    description: 'Redirect to CSS or to the agency portal',
  })
  login(@Req() req: Request, @Res() res: Response): Promise<void> {
    return this.strategy.handleLogin(req, res);
  }

  @Get('callback')
  @ApiOperation({ summary: 'Business BCeID OIDC callback' })
  @ApiResponse({
    status: 302,
    description: 'Redirect to /agency/dashboard or /agency?error=',
  })
  callback(@Req() req: Request, @Res() res: Response): Promise<void> {
    return this.strategy.handleCallback(req, res);
  }
}
