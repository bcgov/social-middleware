import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request, Response } from 'express';
import { AgencySessionService } from './agency-session.service';
import { PinoLogger } from 'nestjs-pino';
import {
  AgencyIdentity,
  AgencyLoginError,
  AgencyLoginErrorCode,
} from './agency-identity';

/**
 * The single path both login modes go through once the identity is verified.
 */
@Injectable()
export class AgencyLoginService {
  private readonly frontendUrl: string;

  constructor(
    config: ConfigService,
    private readonly logger: PinoLogger,
    private readonly session: AgencySessionService,
  ) {
    this.frontendUrl = config
      .get<string>('FRONTEND_URL')!
      .trim()
      .replace(/\/+$/, '');
    this.logger.setContext(AgencyLoginService.name);
  }

  // Becomes async when the eligibility check and session are added
  completeLogin(
    identity: AgencyIdentity,
    res: Response,
    idToken?: string,
  ): Promise<void> {
    this.logger.info(
      {
        userGuid: identity.userGuid,
        businessGuid: identity.businessGuid,
        bceidUsername: identity.username,
      },
      'Agency BCeID identity verified',
    );

    // TODO (Registration check story): ICM eligibility check; deny -> /agency/not-registered
    this.session.start(res, identity, idToken);

    res.redirect(`${this.frontendUrl}/agency/dashboard`);
    return Promise.resolve();
  }

  get landingUrl(): string {
    return `${this.frontendUrl}/agency`;
  }

  /** Revoke and clear the agency session; returns the stored ID token, if any. */
  endSession(req: Request, res: Response): Promise<string | undefined> {
    return this.session.end(req, res);
  }

  /** Log the reason (never tokens, codes or header contents) and send the user back to /agency. */
  fail(res: Response, err: unknown): void {
    const code: AgencyLoginErrorCode =
      err instanceof AgencyLoginError ? err.code : 'auth_failed';
    const reason = err instanceof Error ? err.message : 'unknown error';
    this.logger.warn({ code, reason }, 'Agency login rejected');
    res.redirect(`${this.frontendUrl}/agency?error=${code}`);
  }
}
