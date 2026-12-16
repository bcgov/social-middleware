import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request, Response } from 'express';
import * as jwt from 'jsonwebtoken';
import { PinoLogger } from 'nestjs-pino';
import { v4 as uuidv4 } from 'uuid';
import { SiebelApiService } from '../siebel/siebel-api.service';
import { TokenBlacklistService } from '../auth/services/token-blacklist.service';
import {
  CydbSessionPayload,
  CydbUserInfo,
} from './interfaces/cydb-session-payload.interface';

export const CYDB_SESSION_COOKIE = 'cydb_session';
export const CYDB_REFRESH_COOKIE = 'cydb_refresh';
export const CYDB_ID_TOKEN_COOKIE = 'cydb_id_token';
export const CYDB_OAUTH_COOKIE = 'cydb_pkce';
const PORTAL_AUDIENCE = 'portal';
const REFRESH_AUDIENCE = 'portal-refresh';
const SESSION_SECONDS = 4 * 60 * 60;
const REFRESH_SECONDS = 30 * 60;
const ABSOLUTE_SESSION_SECONDS = 10 * 60 * 60;

interface CydbRefreshPayload extends CydbSessionPayload {
  sessionId: string;
  sessionExpiresAt: number;
  exp: number;
}

/**
 * Session handling for the separate portal. Deliberately independent of the
 * caregiver flow: no User records are written and no UserLoggedIn event is
 * emitted, so none of the caregiver login processes run.
 */
@Injectable()
export class CydbAuthService {
  constructor(
    private readonly configService: ConfigService,
    private readonly siebelApiService: SiebelApiService,
    private readonly tokenBlacklistService: TokenBlacklistService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CydbAuthService.name);
  }

  /** The portal is off unless CYDB_FRONTEND_URL is set to a valid http(s) URL */
  get frontendUrl(): string | null {
    const raw = this.configService.get<string>('CYDB_FRONTEND_URL')?.trim();
    if (!raw) return null;
    try {
      const { protocol } = new URL(raw);
      return ['http:', 'https:'].includes(protocol)
        ? raw.replace(/\/$/, '')
        : null;
    } catch {
      return null;
    }
  }

  get useKongOidc(): boolean {
    return this.configService.get<string>('USE_KONG_OIDC', 'true') === 'true';
  }

  private get secret(): string {
    return this.configService.get<string>('PORTAL_JWT_SECRET')!;
  }

  /** Validates the OIDC claims. Only what the portal needs: no address or birthdate. */
  parseUserInfo(raw: unknown): CydbUserInfo {
    if (!raw || typeof raw !== 'object') {
      throw new Error('Invalid user info');
    }
    const info = raw as Record<string, unknown>;
    if (typeof info.sub !== 'string' || !info.sub) {
      throw new Error("Invalid user info: missing 'sub'");
    }
    const str = (v: unknown): string => (typeof v === 'string' ? v : '');
    const name =
      str(info.name) ||
      [str(info.given_names), str(info.family_name)].filter(Boolean).join(' ');

    return { sub: info.sub, email: str(info.email), name };
  }

  parseKongUserInfoHeader(req: Request): CydbUserInfo {
    const header = req.headers['x-userinfo'];
    const value = Array.isArray(header) ? header[0] : header;
    if (!value) {
      throw new Error('X-Userinfo header missing');
    }
    const decoded = Buffer.from(value, 'base64').toString('utf-8');
    return this.parseUserInfo(JSON.parse(decoded));
  }

  /** Match the ICM contact by BCSC ID. A failed lookup never blocks login. */
  async matchContact(bcscId: string): Promise<string | undefined> {
    try {
      const contact = await this.siebelApiService.getContactByBcscId(bcscId);
      return contact?.Id || undefined;
    } catch (error) {
      this.logger.error({ error }, 'Portal: ICM contact match failed');
      return undefined;
    }
  }

  async createSession(userInfo: CydbUserInfo, res: Response): Promise<void> {
    const contactId = await this.matchContact(userInfo.sub);
    this.issueTokens(
      { ...userInfo, ...(contactId && { contactId }) },
      uuidv4(),
      Math.floor(Date.now() / 1000) + ABSOLUTE_SESSION_SECONDS,
      res,
    );
    this.logger.info({ contactMatched: !!contactId }, 'Portal session created');
  }

  private issueTokens(
    user: CydbUserInfo & { contactId?: string },
    sessionId: string,
    sessionExpiresAt: number,
    res: Response,
  ): void {
    const remaining = sessionExpiresAt - Math.floor(Date.now() / 1000);
    const sessionLifetime = Math.min(SESSION_SECONDS, remaining);
    const refreshLifetime = Math.min(REFRESH_SECONDS, remaining);
    const claims = { ...user, sessionId, sessionExpiresAt };
    const token = jwt.sign({ ...claims, jti: uuidv4() }, this.secret, {
      expiresIn: sessionLifetime,
      audience: PORTAL_AUDIENCE,
    });
    const refreshToken = jwt.sign({ ...claims, jti: uuidv4() }, this.secret, {
      expiresIn: refreshLifetime,
      audience: REFRESH_AUDIENCE,
    });

    res.cookie(
      CYDB_SESSION_COOKIE,
      token,
      this.cookieOptions('strict', sessionLifetime * 1000),
    );
    res.cookie(
      CYDB_REFRESH_COOKIE,
      refreshToken,
      this.cookieOptions('strict', refreshLifetime * 1000),
    );
  }

  /** Returns the payload for a valid, non-revoked portal session, otherwise null */
  async verifySession(req: Request): Promise<CydbSessionPayload | null> {
    const token = (req.cookies as Record<string, string> | undefined)?.[
      CYDB_SESSION_COOKIE
    ];
    if (!token) return null;

    const decoded = this.verifyToken(token, PORTAL_AUDIENCE);
    if (!decoded || (await this.isRevoked(decoded))) return null;
    return decoded;
  }

  async refreshSession(req: Request, res: Response): Promise<boolean> {
    const payload = this.readRefreshToken(req);
    if (!payload || (await this.isRevoked(payload))) return false;

    const remaining = payload.exp - Math.floor(Date.now() / 1000);
    if (
      remaining <= 0 ||
      !(await this.tokenBlacklistService.blacklistOnce(payload.jti, remaining))
    ) {
      return false;
    }

    const { sub, email, name, contactId, sessionId, sessionExpiresAt } =
      payload;
    if (sessionExpiresAt <= Math.floor(Date.now() / 1000)) return false;
    this.issueTokens(
      { sub, email, name, contactId },
      sessionId,
      sessionExpiresAt,
      res,
    );
    return true;
  }

  async endSession(req: Request, res: Response): Promise<void> {
    const payload = await this.verifySession(req);
    const refresh = this.readRefreshToken(req);
    const session = payload?.sessionId ? payload : refresh;
    if (session?.sessionId && session.sessionExpiresAt) {
      const remaining =
        session.sessionExpiresAt - Math.floor(Date.now() / 1000);
      if (remaining > 0) {
        await this.tokenBlacklistService.blacklist(
          session.sessionId,
          remaining,
        );
      }
    } else if (payload?.exp) {
      const remaining = payload.exp - Math.floor(Date.now() / 1000);
      if (remaining > 0) {
        await this.tokenBlacklistService.blacklist(payload.jti, remaining);
      }
    }
    const options = this.cookieOptions('strict');
    res.clearCookie(CYDB_SESSION_COOKIE, options);
    res.clearCookie(CYDB_REFRESH_COOKIE, options);
    res.clearCookie(CYDB_ID_TOKEN_COOKIE, options);
  }

  private verifyToken(
    token: string,
    audience: string,
  ): CydbSessionPayload | null {
    let decoded: string | jwt.JwtPayload;
    try {
      decoded = jwt.verify(token, this.secret, { audience });
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError) return null;
      throw error;
    }
    if (!this.isPayload(decoded)) return null;
    if (
      decoded.sessionExpiresAt !== undefined &&
      decoded.sessionExpiresAt <= Math.floor(Date.now() / 1000)
    ) {
      return null;
    }
    return decoded;
  }

  private readRefreshToken(req: Request): CydbRefreshPayload | null {
    const token = (req.cookies as Record<string, string> | undefined)?.[
      CYDB_REFRESH_COOKIE
    ];
    if (!token) return null;
    const payload = this.verifyToken(token, REFRESH_AUDIENCE);
    if (
      !payload ||
      typeof payload.sessionId !== 'string' ||
      typeof payload.sessionExpiresAt !== 'number' ||
      typeof payload.exp !== 'number'
    ) {
      return null;
    }
    return payload as CydbRefreshPayload;
  }

  private async isRevoked(payload: CydbSessionPayload): Promise<boolean> {
    return (
      (await this.tokenBlacklistService.isBlacklisted(payload.jti)) ||
      (!!payload.sessionId &&
        (await this.tokenBlacklistService.isBlacklisted(payload.sessionId)))
    );
  }

  setIdTokenCookie(res: Response, idToken: string): void {
    res.cookie(
      CYDB_ID_TOKEN_COOKIE,
      idToken,
      this.cookieOptions('strict', ABSOLUTE_SESSION_SECONDS * 1000),
    );
  }

  // 'lax' is required for the short-lived OAuth cookies: the BCSC redirect
  // back to the callback is a cross-site navigation that 'strict' would drop.
  cookieOptions(sameSite: 'strict' | 'lax', maxAge?: number) {
    const cookieDomain =
      this.configService.get<string>('COOKIE_DOMAIN') || undefined;
    return {
      path: '/',
      httpOnly: true,
      secure:
        this.configService.get<string>('NODE_ENV') === 'production' ||
        !!this.frontendUrl?.startsWith('https://'),
      sameSite,
      ...(maxAge && { maxAge }),
      ...(cookieDomain && { domain: cookieDomain }),
    };
  }

  private isPayload(value: unknown): value is CydbSessionPayload {
    if (!value || typeof value !== 'object') return false;
    const v = value as Record<string, unknown>;
    return (
      typeof v.sub === 'string' &&
      typeof v.email === 'string' &&
      typeof v.name === 'string' &&
      typeof v.jti === 'string' &&
      (v.contactId === undefined || typeof v.contactId === 'string') &&
      (v.sessionId === undefined || typeof v.sessionId === 'string') &&
      (v.sessionExpiresAt === undefined ||
        typeof v.sessionExpiresAt === 'number') &&
      (v.sessionId === undefined) === (v.sessionExpiresAt === undefined)
    );
  }
}
