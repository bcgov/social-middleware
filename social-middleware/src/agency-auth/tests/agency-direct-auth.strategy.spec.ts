import axios, { AxiosError } from 'axios';
import { generateKeyPairSync } from 'crypto';
import * as jwt from 'jsonwebtoken';
import { ConfigService } from '@nestjs/config';
import { PinoLogger } from 'nestjs-pino';
import { CookieOptions, Request, Response } from 'express';
import { AgencyLoginService } from '../agency-login.service';
import { CssOidcService } from '../css-oidc.service';
import { AgencyDirectAuthStrategy } from '../strategies/agency-direct-auth.strategy';
import { AgencySessionService } from '../agency-session.service';

jest.mock('axios', () => {
  const actual = jest.requireActual<typeof import('axios')>('axios');
  return {
    __esModule: true,
    ...actual,
    default: { get: jest.fn(), post: jest.fn() },
  };
});
const mockedGet = axios.get as jest.Mock;
const mockedPost = axios.post as jest.Mock;

const AUTHORITY = 'https://css.example/auth/realms/standard';
const CLIENT_ID = 'agency-portal-1234';
const USER_GUID = '0BF4843F9BF2423ABB2A5AA88B725D89';
const BUSINESS_GUID = 'A1B2C3D4E5F60718293A4B5C6D7E8F90';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});

const session = {
  start: jest.fn(),
  end: jest.fn(),
} as unknown as AgencySessionService;

const jwk = {
  ...publicKey.export({ format: 'jwk' }),
  kid: 'k1',
  use: 'sig',
  alg: 'RS256',
};

const config = new ConfigService({
  AGENCY_CSS_AUTHORITY: AUTHORITY,
  AGENCY_CSS_CLIENT_ID: CLIENT_ID,
  AGENCY_CSS_CLIENT_SECRET: 'secret',
  MIDDLEWARE_URL: 'http://localhost:3001',
  FRONTEND_URL: 'http://localhost:5173',
});

const logger = {
  setContext: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
} as unknown as PinoLogger;

const discovery = {
  issuer: AUTHORITY,
  authorization_endpoint: `${AUTHORITY}/protocol/openid-connect/auth`,
  token_endpoint: `${AUTHORITY}/protocol/openid-connect/token`,
  jwks_uri: `${AUTHORITY}/protocol/openid-connect/certs`,
};

const claims = {
  preferred_username: `${USER_GUID.toLowerCase()}@bceidbusiness`,
  identity_provider: 'bceidbusiness',
  bceid_user_guid: USER_GUID,
  bceid_business_guid: BUSINESS_GUID,
  bceid_business_name: 'Acme Agency',
};

const signIdToken = (
  nonce: string,
  opts: jwt.SignOptions = {},
  payload = claims,
) =>
  jwt.sign({ ...payload, nonce }, privateKey, {
    algorithm: 'RS256',
    keyid: 'k1',
    issuer: AUTHORITY,
    audience: CLIENT_ID,
    expiresIn: '5m',
    ...opts,
  });

const mockRes = () => {
  const res = {
    cookie: jest.fn(),
    clearCookie: jest.fn(),
    redirect: jest.fn(),
  };
  return res as unknown as Response & typeof res;
};

const build = () => {
  const oidc = new CssOidcService(config, logger);
  const loginService = new AgencyLoginService(config, logger, session);
  return new AgencyDirectAuthStrategy(config, oidc, loginService, logger);
};

// Run /login, then build a callback request from what it produced
const startLogin = async (strategy: AgencyDirectAuthStrategy) => {
  const res = mockRes();
  await strategy.handleLogin({} as Request, res);
  const url = new URL(res.redirect.mock.calls[0][0] as string);
  const [name, value, options] = res.cookie.mock.calls[0] as [
    string,
    string,
    CookieOptions,
  ];
  const tx = JSON.parse(value) as {
    state: string;
    nonce: string;
    codeVerifier: string;
  };
  return { url, name, value, options, tx };
};

describe('AgencyDirectAuthStrategy', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedGet.mockImplementation((url: string) =>
      Promise.resolve({
        data: url.endsWith('/certs') ? { keys: [jwk] } : discovery,
      }),
    );
  });

  it('login redirects to CSS with bceidbusiness hint, PKCE S256 and a Lax transaction cookie', async () => {
    const { url, name, options, tx } = await startLogin(build());

    expect(url.origin + url.pathname).toBe(discovery.authorization_endpoint);
    expect(url.searchParams.get('kc_idp_hint')).toBe('bceidbusiness');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe(tx.state);
    expect(url.searchParams.get('nonce')).toBe(tx.nonce);
    expect(url.searchParams.get('redirect_uri')).toBe(
      'http://localhost:3001/auth/agency/callback',
    );
    expect(url.searchParams.get('code_challenge')).not.toBe(tx.codeVerifier);
    expect(name).toBe('agency_oauth_tx');
    expect(options).toMatchObject({ httpOnly: true, sameSite: 'lax' });
  });

  it('callback exchanges the code, verifies the ID token and lands on /agency/dashboard', async () => {
    const strategy = build();
    const { name, value, tx } = await startLogin(strategy);
    mockedPost.mockResolvedValue({
      data: { id_token: signIdToken(tx.nonce), access_token: 'a' },
    });

    const res = mockRes();
    await strategy.handleCallback(
      {
        query: { code: 'c', state: tx.state },
        cookies: { [name]: value },
      } as unknown as Request,
      res,
    );

    expect(res.redirect).toHaveBeenCalledWith(
      'http://localhost:5173/agency/dashboard',
    );
    expect(res.clearCookie).toHaveBeenCalledWith(
      'agency_oauth_tx',
      expect.anything(),
    );
    const body = new URLSearchParams(mockedPost.mock.calls[0][1] as string);
    expect(body.get('code_verifier')).toBe(tx.codeVerifier);
  });
  it.each([
    ['missing state', () => ({ code: 'c' }), true],
    ['mismatched state', (s: string) => ({ code: 'c', state: `${s}x` }), true],
    ['missing cookie', (s: string) => ({ code: 'c', state: s }), false],
  ])(
    '%s redirects with state_mismatch and never calls CSS',
    async (_l, query, withCookie) => {
      const strategy = build();
      const { name, value, tx } = await startLogin(strategy);
      const res = mockRes();
      await strategy.handleCallback(
        {
          query: query(tx.state),
          cookies: withCookie ? { [name]: value } : {},
        } as unknown as Request,
        res,
      );
      expect(res.redirect).toHaveBeenCalledWith(
        'http://localhost:5173/agency?error=state_mismatch',
      );
      expect(mockedPost).not.toHaveBeenCalled();
    },
  );

  it('user cancelling at CSS maps to login_cancelled', async () => {
    const strategy = build();
    const { name, value, tx } = await startLogin(strategy);
    const res = mockRes();
    await strategy.handleCallback(
      {
        query: { error: 'access_denied', state: tx.state },
        cookies: { [name]: value },
      } as unknown as Request,
      res,
    );
    expect(res.redirect).toHaveBeenCalledWith(
      'http://localhost:5173/agency?error=login_cancelled',
    );
  });
  it.each([
    ['wrong audience', { audience: 'other-client' }, undefined, 'auth_failed'],
    [
      'wrong issuer',
      { issuer: 'https://evil.example' },
      undefined,
      'auth_failed',
    ],
    ['expired', { expiresIn: -10 }, undefined, 'auth_failed'],
    ['wrong nonce', {}, 'other-nonce', 'auth_failed'],
  ])('rejects an ID token with %s', async (_l, opts, nonceOverride, code) => {
    const strategy = build();
    const { name, value, tx } = await startLogin(strategy);
    mockedPost.mockResolvedValue({
      data: {
        id_token: signIdToken(nonceOverride ?? tx.nonce, opts),
        access_token: 'a',
      },
    });
    const res = mockRes();
    await strategy.handleCallback(
      {
        query: { code: 'c', state: tx.state },
        cookies: { [name]: value },
      } as unknown as Request,
      res,
    );
    expect(res.redirect).toHaveBeenCalledWith(
      `http://localhost:5173/agency?error=${code}`,
    );
  });

  it('rejects an ID token signed with a key not in the JWKS', async () => {
    const strategy = build();
    const { name, value, tx } = await startLogin(strategy);
    const other = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    }).privateKey;
    const forged = jwt.sign({ ...claims, nonce: tx.nonce }, other, {
      algorithm: 'RS256',
      keyid: 'k1',
      issuer: AUTHORITY,
      audience: CLIENT_ID,
      expiresIn: '5m',
    });
    mockedPost.mockResolvedValue({
      data: { id_token: forged, access_token: 'a' },
    });
    const res = mockRes();
    await strategy.handleCallback(
      {
        query: { code: 'c', state: tx.state },
        cookies: { [name]: value },
      } as unknown as Request,
      res,
    );
    expect(res.redirect).toHaveBeenCalledWith(
      'http://localhost:5173/agency?error=auth_failed',
    );
  });

  it('rejects a verified token that is not Business BCeID with invalid_identity', async () => {
    const strategy = build();
    const { name, value, tx } = await startLogin(strategy);
    mockedPost.mockResolvedValue({
      data: {
        id_token: signIdToken(
          tx.nonce,
          {},
          {
            ...claims,
            preferred_username: 'abc@idir',
            identity_provider: 'idir',
          },
        ),
        access_token: 'a',
      },
    });
    const res = mockRes();
    await strategy.handleCallback(
      {
        query: { code: 'c', state: tx.state },
        cookies: { [name]: value },
      } as unknown as Request,
      res,
    );
    expect(res.redirect).toHaveBeenCalledWith(
      'http://localhost:5173/agency?error=invalid_identity',
    );
  });

  it('a failed token exchange never logs the axios error (it carries the client secret)', async () => {
    const strategy = build();
    const { name, value, tx } = await startLogin(strategy);
    const axiosErr = Object.assign(new AxiosError('Request failed'), {
      config: { data: 'client_secret=secret' },
      response: { status: 400, data: { error: 'invalid_grant' } },
    });
    mockedPost.mockRejectedValue(axiosErr);
    const res = mockRes();
    await strategy.handleCallback(
      {
        query: { code: 'c', state: tx.state },
        cookies: { [name]: value },
      } as unknown as Request,
      res,
    );
    expect(res.redirect).toHaveBeenCalledWith(
      'http://localhost:5173/agency?error=auth_failed',
    );
    const logged = JSON.stringify([
      (logger.error as jest.Mock).mock.calls,
      (logger.warn as jest.Mock).mock.calls,
    ]);
    expect(logged).not.toContain('secret');
    expect(logged).toContain('invalid_grant');
  });
});
