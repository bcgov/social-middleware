import { Injectable } from '@nestjs/common';
import { Request, Response } from 'express';
import { AgencyLoginError, parseAgencyClaims } from '../agency-identity';
import { AgencyLoginService } from '../agency-login.service';
import { AgencyAuthStrategy } from './agency-auth-strategy.interface';

/**
 * Kong mode (gateway environments): Kong's OIDC plugin handles the CSS flow
 * and injects X-Userinfo. Trusted ONLY because the deployment guarantees these
 * routes are reachable solely through Kong. Header contents are never logged.
 */

@Injectable()
export class AgencyKongAuthStrategy implements AgencyAuthStrategy {
  constructor(private readonly loginService: AgencyLoginService) {}

  handleLogin(req: Request, res: Response): Promise<void> {
    return this.process(req, res);
  }

  handleCallback(req: Request, res: Response): Promise<void> {
    return this.process(req, res);
  }

  async handleLogout(req: Request, res: Response): Promise<void> {
    await this.loginService.endSession(req, res);
    // TODO (Kong deployment): go through the agency route's OIDC logout once the
    // gateway path is known; until then the CSS SSO session outlives this logout
    res.redirect(this.loginService.landingUrl);
  }

  private async process(req: Request, res: Response): Promise<void> {
    try {
      const header = req.headers['x-userinfo'];
      // A repeated header is rejected, not "first one wins"
      if (typeof header !== 'string' || header === '') {
        throw new AgencyLoginError(
          'auth_failed',
          'X-Userinfo header missing or repeated',
        );
      }

      let claims: unknown;
      try {
        claims = JSON.parse(Buffer.from(header, 'base64').toString('utf-8'));
      } catch {
        throw new AgencyLoginError(
          'invalid_identity',
          'X-Userinfo could not be decoded',
        );
      }

      await this.loginService.completeLogin(parseAgencyClaims(claims), res);
    } catch (err) {
      this.loginService.fail(res, err);
    }
  }
}
