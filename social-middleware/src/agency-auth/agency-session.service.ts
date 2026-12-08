import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CookieOptions, Request, Response } from 'express';
import * as jwt from 'jsonwebtoken';
import { v4 as uuidv4 } from 'uuid';
import { TokenBlacklistService } from '../auth/services/token-blacklist.service';
import { AgencyIdentity } from './agency-identity';

export const AGENCY_SESSION_COOKIE = 'agency_session';
export const AGENCY_ID_TOKEN_COOKIE = 'agency_id_token';
const SESSION_TTL_SECONDS = 4 * 60 * 60;
// Own namespace in the shared Redis blacklist, apart from caregiver tokens
const BLACKLIST_PREFIX = 'agency:';

export interface AgencySessionPayload {
  sub: string; // bceid_user_guid
  businessGuid: string;
  businessName: string;
  name: string;
  email: string;
  role: 'agency_user';
  jti: string;
  iat: number;
  exp: number;
}

/**
 * Agency session: own cookie, own JWT secret, never accepted by the caregiver guard.
 */
@Injectable()
export class AgencySessionService {
  private readonly secure: boolean;
  private readonly cookieDomain: string | undefined;

  constructor(
    private readonly config: ConfigService,
    private readonly blacklist: TokenBlacklistService,
  ) {
    const frontendUrl = config.get<string>('FRONTEND_URL', '').trim();
    this.secure =
      config.get<string>('NODE_ENV') === 'production' ||
      frontendUrl.startsWith('https://');
    this.cookieDomain = config.get<string>('COOKIE_DOMAIN') || undefined;
  }
  start(res: Response, identity: AgencyIdentity, idToken?: string): void {
    const token = jwt.sign(
      {
        sub: identity.userGuid,
        businessGuid: identity.businessGuid,
        businessName: identity.businessName,
        name: identity.displayName || identity.username,
        email: identity.email,
        role: 'agency_user',
        jti: uuidv4(),
      },
      this.secret,
      { algorithm: 'HS256', expiresIn: SESSION_TTL_SECONDS },
    );
    const options = {
      ...this.cookieOptions(),
      maxAge: SESSION_TTL_SECONDS * 1000,
    };
    res.cookie(AGENCY_SESSION_COOKIE, token, options);
    // Kept for id_token_hint at CSS logout (direct mode only)
    if (idToken) res.cookie(AGENCY_ID_TOKEN_COOKIE, idToken, options);
  }

  /** The current session, or null when missing, invalid, expired or revoked. */
  async read(req: Request): Promise<AgencySessionPayload | null> {
    const payload = this.verify(req);
    if (!payload) return null;
    try {
      const revoked = await this.blacklist.isBlacklisted(
        BLACKLIST_PREFIX + payload.jti,
      );
      return revoked ? null : payload;
    } catch {
      return null; // fail closed when Redis is unavailable
    }
  }

  /** Revoke and clear the session. Returns the stored ID token, if any. */
  async end(req: Request, res: Response): Promise<string | undefined> {
    const payload = this.verify(req);
    if (payload) {
      const remaining = payload.exp - Math.floor(Date.now() / 1000);
      if (remaining > 0) {
        try {
          await this.blacklist.blacklist(
            BLACKLIST_PREFIX + payload.jti,
            remaining,
          );
        } catch {
          // The cookie is cleared below; the token still expires on its own
        }
      }
    }
    const idToken = this.cookie(req, AGENCY_ID_TOKEN_COOKIE);
    res.clearCookie(AGENCY_SESSION_COOKIE, this.cookieOptions());
    res.clearCookie(AGENCY_ID_TOKEN_COOKIE, this.cookieOptions());
    return idToken;
  }

  private verify(req: Request): AgencySessionPayload | null {
    const token = this.cookie(req, AGENCY_SESSION_COOKIE);
    if (!token) return null;
    try {
      const p = jwt.verify(token, this.secret, {
        algorithms: ['HS256'],
      }) as Partial<AgencySessionPayload>;
      return p.role === 'agency_user' &&
        typeof p.sub === 'string' &&
        typeof p.jti === 'string' &&
        typeof p.exp === 'number'
        ? (p as AgencySessionPayload)
        : null;
    } catch {
      return null;
    }
  }

  /** Read lazily so environments without agency login still boot. */
  private get secret(): string {
    const secret = this.config.get<string>('AGENCY_JWT_SECRET')?.trim();
    if (!secret) throw new Error('AGENCY_JWT_SECRET is not configured');
    if (secret === this.config.get<string>('JWT_SECRET')?.trim()) {
      throw new Error('AGENCY_JWT_SECRET must differ from JWT_SECRET');
    }
    return secret;
  }

  private cookie(req: Request, name: string): string | undefined {
    const value = (req.cookies as Record<string, unknown> | undefined)?.[name];
    return typeof value === 'string' && value !== '' ? value : undefined;
  }
  private cookieOptions(): CookieOptions {
    return {
      path: '/',
      httpOnly: true,
      secure: this.secure,
      sameSite: 'strict',
      ...(this.cookieDomain && { domain: this.cookieDomain }),
    };
  }
}
