import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosError } from 'axios';
import { createPublicKey, JsonWebKey, KeyObject } from 'crypto';
import * as jwt from 'jsonwebtoken';
import { PinoLogger } from 'nestjs-pino';
import { AgencyLoginError } from './agency-identity';

interface DiscoveryDocument {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
}

interface TokenResponse {
  id_token: string;
  access_token: string;
}

type Jwk = JsonWebKey & { kid?: string; use?: string };

const HTTP_TIMEOUT_MS = 10_000;
const DISCOVERY_TTL_MS = 60 * 60 * 1000;
const JWKS_MIN_REFRESH_MS = 60 * 1000;

/**
 * Direct-mode client for the CSS (Pathfinder SSO) Standard realm.
 * Confidential client: the code is exchanged here, tokens never reach the browser.
 * Holds no per-request state; the login transaction lives in a cookie.
 */
@Injectable()
export class CssOidcService {
  private discovery?: { doc: DiscoveryDocument; fetchedAt: number };
  private signingKeys = new Map<string, KeyObject>();
  private keysFetchedAt = 0;

  constructor(
    private readonly config: ConfigService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CssOidcService.name);
  }

  get redirectUri(): string {
    return `${this.trimSlash(this.required('MIDDLEWARE_URL'))}/auth/agency/callback`;
  }

  async buildAuthorizationUrl(params: {
    state: string;
    nonce: string;
    codeChallenge: string;
  }): Promise<string> {
    const { authorization_endpoint } = await this.getDiscovery();
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: this.required('AGENCY_CSS_CLIENT_ID'),
      redirect_uri: this.redirectUri,
      scope: 'openid',
      state: params.state,
      nonce: params.nonce,
      code_challenge: params.codeChallenge,
      code_challenge_method: 'S256',
      kc_idp_hint: 'bceidbusiness',
    });
    return `${authorization_endpoint}?${query.toString()}`;
  }
  /** RP-initiated logout at CSS, so the next login asks for credentials again. */
  async buildLogoutUrl(
    postLogoutRedirectUri: string,
    idToken?: string,
  ): Promise<string> {
    const { end_session_endpoint } = await this.getDiscovery();
    const endpoint =
      end_session_endpoint ??
      `${this.trimSlash(this.required('AGENCY_CSS_AUTHORITY'))}/protocol/openid-connect/logout`;
    const query = new URLSearchParams({
      client_id: this.required('AGENCY_CSS_CLIENT_ID'),
      post_logout_redirect_uri: postLogoutRedirectUri,
    });
    if (idToken) query.set('id_token_hint', idToken);
    return `${endpoint}?${query.toString()}`;
  }

  async exchangeCode(
    code: string,
    codeVerifier: string,
  ): Promise<TokenResponse> {
    const { token_endpoint } = await this.getDiscovery();
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.redirectUri,
      code_verifier: codeVerifier,
      client_id: this.required('AGENCY_CSS_CLIENT_ID'),
      client_secret: this.required('AGENCY_CSS_CLIENT_SECRET'),
    });

    try {
      const { data } = await axios.post<TokenResponse>(
        token_endpoint,
        body.toString(),
        {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          timeout: HTTP_TIMEOUT_MS,
        },
      );
      if (!data?.id_token) {
        throw new AgencyLoginError(
          'auth_failed',
          'Token response has no id_token',
        );
      }
      return data;
    } catch (err) {
      if (err instanceof AgencyLoginError) throw err;
      // Log status and OAuth error code only: the axios error carries the request body (secret, code)
      const status =
        err instanceof AxiosError ? err.response?.status : undefined;
      const data: unknown =
        err instanceof AxiosError ? err.response?.data : undefined;
      const oauthError =
        data && typeof data === 'object'
          ? (data as Record<string, unknown>).error
          : undefined;
      this.logger.error({ status, oauthError }, 'CSS token exchange failed');
      throw new AgencyLoginError('auth_failed', 'Token exchange failed');
    }
  }

  /**
   * Verify the ID token signature against the discovery jwks_uri and validate
   * iss, aud, exp and nonce. Returns the verified claims.
   */
  async verifyIdToken(
    idToken: string,
    expectedNonce: string,
  ): Promise<jwt.JwtPayload> {
    const { issuer, jwks_uri } = await this.getDiscovery();

    const decoded = jwt.decode(idToken, { complete: true });
    const kid = decoded?.header.kid;
    if (!kid) {
      throw new AgencyLoginError('auth_failed', 'ID token has no kid');
    }
    const key = await this.getSigningKey(kid, jwks_uri);

    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(idToken, key, {
        algorithms: ['RS256'],
        issuer,
        audience: this.required('AGENCY_CSS_CLIENT_ID'),
      }) as jwt.JwtPayload;
    } catch (err) {
      const reason = err instanceof Error ? err.name : 'unknown';
      throw new AgencyLoginError(
        'auth_failed',
        `ID token verification failed: ${reason}`,
      );
    }

    if (payload.nonce !== expectedNonce) {
      throw new AgencyLoginError('auth_failed', 'ID token nonce mismatch');
    }
    return payload;
  }

  private async getDiscovery(): Promise<DiscoveryDocument> {
    if (
      this.discovery &&
      Date.now() - this.discovery.fetchedAt < DISCOVERY_TTL_MS
    ) {
      return this.discovery.doc;
    }
    const url = `${this.trimSlash(this.required('AGENCY_CSS_AUTHORITY'))}/.well-known/openid-configuration`;
    const { data } = await axios.get<DiscoveryDocument>(url, {
      timeout: HTTP_TIMEOUT_MS,
    });
    if (
      !data?.issuer ||
      !data.authorization_endpoint ||
      !data.token_endpoint ||
      !data.jwks_uri
    ) {
      throw new Error('CSS discovery document is incomplete');
    }
    this.discovery = { doc: data, fetchedAt: Date.now() };
    return data;
  }

  private async getSigningKey(
    kid: string,
    jwksUri: string,
  ): Promise<KeyObject> {
    const cached = this.signingKeys.get(kid);
    if (cached) return cached;

    // Unknown kid: CSS may have rotated keys. Refetch, but not more than once a minute.
    if (Date.now() - this.keysFetchedAt > JWKS_MIN_REFRESH_MS) {
      const { data } = await axios.get<{ keys?: Jwk[] }>(jwksUri, {
        timeout: HTTP_TIMEOUT_MS,
      });
      this.keysFetchedAt = Date.now();
      this.signingKeys = new Map(
        (data?.keys ?? [])
          .filter((k) => k.kid && k.kty === 'RSA' && (k.use ?? 'sig') === 'sig')
          .map((k) => [k.kid!, createPublicKey({ key: k, format: 'jwk' })]),
      );
    }

    const key = this.signingKeys.get(kid);
    if (!key) {
      throw new AgencyLoginError(
        'auth_failed',
        'ID token signed with unknown key',
      );
    }
    return key;
  }

  private required(key: string): string {
    const value = this.config.get<string>(key)?.trim();
    if (!value) throw new Error(`${key} is not configured`);
    return value;
  }
  private trimSlash(url: string): string {
    return url.replace(/\/+$/, '');
  }
}
