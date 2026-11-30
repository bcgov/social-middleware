import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { CookieOptions, Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { AgencyLoginError, parseAgencyClaims } from '../agency-identity';
import { AgencyLoginService } from '../agency-login.service';
import { CssOidcService } from '../css-oidc.service';
import { AgencyAuthStrategy } from './agency-auth-strategy.interface';

const TX_COOKIE = 'agency_oauth_tx';
const TX_TTL_MS = 10 * 60 * 1000;

interface LoginTransaction {
  state: string;
  nonce: string;
  codeVerifier: string;
}

/**
 * Direct mode (local development): middleware is a confidential CSS client.
 */
@Injectable()
export class AgencyDirectAuthStrategy implements AgencyAuthStrategy {
  private readonly secureCookies: boolean;

  constructor(
    config: ConfigService,
    private readonly oidc: CssOidcService,
    private readonly loginService: AgencyLoginService,
    private readonly logger: PinoLogger,
  ) {
    const middlewareUrl = config.get<string>('MIDDLEWARE_URL', '').trim();
    this.secureCookies =
      config.get<string>('NODE_ENV') === 'production' ||
      middlewareUrl.startsWith('https://');
    this.logger.setContext(AgencyDirectAuthStrategy.name);
  }

  async handleLogin(req: Request, res: Response): Promise<void> {
    try {
      const tx: LoginTransaction = {
        state: randomBytes(32).toString('base64url'),
        nonce: randomBytes(32).toString('base64url'),
        codeVerifier: randomBytes(32).toString('base64url'),
      };
      const codeChallenge = createHash('sha256')
        .update(tx.codeVerifier)
        .digest('base64url');

      const url = await this.oidc.buildAuthorizationUrl({
        state: tx.state,
        nonce: tx.nonce,
        codeChallenge,
      });

      res.cookie(TX_COOKIE, JSON.stringify(tx), {
        ...this.txCookieOptions(),
        maxAge: TX_TTL_MS,
      });
      res.redirect(url);
    } catch (err) {
      this.loginService.fail(res, err);
    }
  }

  async handleCallback(req: Request, res: Response): Promise<void> {
    const tx = this.readTransaction(req);
    // One-time use, whatever the outcome
    res.clearCookie(TX_COOKIE, this.txCookieOptions());

    try {
      const state = this.queryParam(req, 'state');
      if (!tx || !state || !this.safeEqual(state, tx.state)) {
        throw new AgencyLoginError(
          'state_mismatch',
          'Missing or mismatched state',
        );
      }

      const idpError = this.queryParam(req, 'error');
      if (idpError) {
        throw new AgencyLoginError(
          idpError === 'access_denied' ? 'login_cancelled' : 'auth_failed',
          `CSS returned error: ${idpError}`,
        );
      }

      const code = this.queryParam(req, 'code');
      if (!code) {
        throw new AgencyLoginError('auth_failed', 'Missing authorization code');
      }

      const tokens = await this.oidc.exchangeCode(code, tx.codeVerifier);
      const claims = await this.oidc.verifyIdToken(tokens.id_token, tx.nonce);
      const identity = parseAgencyClaims(claims);

      await this.loginService.completeLogin(identity, res, tokens.id_token);
    } catch (err) {
      this.loginService.fail(res, err);
    }
  }

  async handleLogout(req: Request, res: Response): Promise<void> {
    const idToken = await this.loginService.endSession(req, res);
    const landing = this.loginService.landingUrl;
    try {
      res.redirect(await this.oidc.buildLogoutUrl(landing, idToken));
    } catch (err) {
      // CSS unreachable: the local session is already gone
      this.logger.warn(
        { reason: err instanceof Error ? err.message : 'unknown error' },
        'CSS logout URL unavailable',
      );
      res.redirect(landing);
    }
  }

  /**
   * Lax, not Strict: the browser must send this cookie on the top-level
   * redirect back from CSS, which is a cross-site navigation.
   */
  private txCookieOptions(): CookieOptions {
    return {
      path: '/',
      httpOnly: true,
      secure: this.secureCookies,
      sameSite: 'lax',
    };
  }

  private readTransaction(req: Request): LoginTransaction | null {
    const raw = (req.cookies as Record<string, unknown> | undefined)?.[
      TX_COOKIE
    ];
    if (typeof raw !== 'string') return null;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      return typeof parsed.state === 'string' &&
        typeof parsed.nonce === 'string' &&
        typeof parsed.codeVerifier === 'string'
        ? (parsed as unknown as LoginTransaction)
        : null;
    } catch {
      return null;
    }
  }

  /** Single string value only; repeated parameters are rejected. */
  private queryParam(req: Request, name: string): string | null {
    const value = req.query[name];
    return typeof value === 'string' && value !== '' ? value : null;
  }

  private safeEqual(a: string, b: string): boolean {
    const ab = Buffer.from(a);
    const bb = Buffer.from(b);
    return ab.length === bb.length && timingSafeEqual(ab, bb);
  }
}
