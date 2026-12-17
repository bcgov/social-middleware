import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import * as cookieParser from 'cookie-parser';
import axios from 'axios';
import { PinoLogger } from 'nestjs-pino';
import { Server } from 'http';
import * as request from 'supertest';
import { CydbAuthController } from './cydb-auth.controller';
import { CydbAuthService } from './cydb-auth.service';
import { CydbBcscOAuthService } from './cydb-bcsc-oauth.service';
import { CydbSessionGuard } from './cydb-session.guard';

describe('CYDB refresh endpoint', () => {
  let app: INestApplication;
  const auth = {
    frontendUrl: 'http://localhost:5174' as string | null,
    refreshSession: jest.fn(),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [CydbAuthController],
      providers: [
        { provide: CydbAuthService, useValue: auth },
        { provide: CydbBcscOAuthService, useValue: {} },
        { provide: ConfigService, useValue: {} },
        { provide: PinoLogger, useValue: { setContext: jest.fn() } },
        { provide: CydbSessionGuard, useValue: {} },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns an empty 200 response for a refresh and 401 for a rejected token', async () => {
    auth.refreshSession
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    await request(app.getHttpServer() as Server)
      .post('/cydb/auth/refresh')
      .expect(200, '');
    await request(app.getHttpServer() as Server)
      .post('/cydb/auth/refresh')
      .expect(401);
  });

  it('returns 404 when the portal is disabled', async () => {
    auth.frontendUrl = null;
    await request(app.getHttpServer() as Server)
      .post('/cydb/auth/refresh')
      .expect(404);
    auth.frontendUrl = 'http://localhost:5174';
  });
});

describe('CYDB login redirects', () => {
  let app: INestApplication;
  let oauth: CydbBcscOAuthService;
  const user = { sub: 'bcsc-1', email: 'a@b.ca', name: 'A B' };
  const auth = {
    frontendUrl: 'https://portal.example.ca',
    useKongOidc: false,
    cookieOptions: jest.fn(() => ({ path: '/', httpOnly: true })),
    parseUserInfo: jest.fn(() => user),
    parseKongUserInfoHeader: jest.fn(() => user),
    createSession: jest.fn().mockResolvedValue(undefined),
    setIdTokenCookie: jest.fn(),
  };
  const config: Record<string, string> = {
    MIDDLEWARE_URL: 'https://middleware.example.ca',
    PORTAL_BCSC_CLIENT_ID: 'client',
    PORTAL_BCSC_CLIENT_SECRET: 'secret',
    BCSC_AUTHORITY: 'https://identity.example.ca',
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [CydbAuthController],
      providers: [
        { provide: CydbAuthService, useValue: auth },
        CydbBcscOAuthService,
        {
          provide: ConfigService,
          useValue: { get: (key: string) => config[key] },
        },
        {
          provide: PinoLogger,
          useValue: { setContext: jest.fn(), error: jest.fn() },
        },
        { provide: CydbSessionGuard, useValue: {} },
      ],
    }).compile();
    oauth = module.get(CydbBcscOAuthService);
    app = module.createNestApplication();
    app.use(cookieParser());
    await app.init();
  });

  beforeEach(() => {
    auth.useKongOidc = false;
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  it('preserves the redirect through direct OAuth without changing either OIDC redirect URI', async () => {
    const destination =
      'https://portal.example.ca/appointments?from=login#next';
    const login = await request(app.getHttpServer() as Server)
      .get('/cydb/auth/login')
      .query({ redirect_uri: destination })
      .expect(302);
    const authorization = new URL(login.headers.location);
    expect(authorization.searchParams.get('redirect_uri')).toBe(
      'https://middleware.example.ca/cydb/auth/callback',
    );
    const cookie = (
      login.headers['set-cookie'] as unknown as string[]
    )[0].split(';')[0];
    const post = jest.spyOn(axios, 'post').mockResolvedValue({
      data: { access_token: 'access', id_token: 'id' },
    });
    jest.spyOn(oauth, 'getUserInfo').mockResolvedValue(user);

    await request(app.getHttpServer() as Server)
      .get('/cydb/auth/callback')
      .query({
        code: 'code',
        state: authorization.searchParams.get('state'),
        redirect_uri: 'https://evil.example/',
      })
      .set('Cookie', cookie)
      .expect(302)
      .expect('Location', destination);

    const tokenBody = new URLSearchParams(post.mock.calls[0][1] as string);
    expect(tokenBody.get('redirect_uri')).toBe(
      'https://middleware.example.ca/cydb/auth/callback',
    );
    expect(auth.createSession).toHaveBeenCalledWith(user, expect.anything());
  });

  it('uses the default frontend callback when no redirect is provided', async () => {
    const login = await request(app.getHttpServer() as Server)
      .get('/cydb/auth/login')
      .expect(302);
    const authorization = new URL(login.headers.location);
    const cookie = (
      login.headers['set-cookie'] as unknown as string[]
    )[0].split(';')[0];
    jest.spyOn(oauth, 'exchangeCode').mockResolvedValue({
      access_token: 'access',
      id_token: 'id',
    });
    jest.spyOn(oauth, 'getUserInfo').mockResolvedValue(user);
    await request(app.getHttpServer() as Server)
      .get('/cydb/auth/callback')
      .query({ code: 'code', state: authorization.searchParams.get('state') })
      .set('Cookie', cookie)
      .expect(302)
      .expect('Location', 'https://portal.example.ca/auth/callback');
  });

  it('honors a same-origin redirect on Kong login but ignores callback query parameters', async () => {
    auth.useKongOidc = true;
    await request(app.getHttpServer() as Server)
      .get('/cydb/auth/login')
      .query({ redirect_uri: '/dashboard?tab=1' })
      .set('X-Userinfo', 'userinfo')
      .expect(302)
      .expect('Location', 'https://portal.example.ca/dashboard?tab=1');
    await request(app.getHttpServer() as Server)
      .get('/cydb/auth/callback')
      .query({ redirect_uri: 'https://portal.example.ca/dashboard' })
      .set('X-Userinfo', 'userinfo')
      .expect(302)
      .expect('Location', 'https://portal.example.ca/auth/callback');
  });

  it.each([
    'https://evil.example/',
    '//evil.example/',
    'https://portal.example.ca@evil.example/',
    'javascript:alert(1)',
    '',
  ])('rejects invalid login redirect %s', async (redirect_uri) => {
    await request(app.getHttpServer() as Server)
      .get('/cydb/auth/login')
      .query({ redirect_uri })
      .expect(400);
  });

  it('rejects a tampered redirect in the OAuth cookie', async () => {
    const cookie = encodeURIComponent(
      JSON.stringify({
        state: 'state',
        codeVerifier: 'verifier',
        redirectUri: 'https://evil.example/',
      }),
    );
    await request(app.getHttpServer() as Server)
      .get('/cydb/auth/callback')
      .query({ code: 'code', state: 'state' })
      .set('Cookie', `cydb_pkce=${cookie}`)
      .expect(302)
      .expect(
        'Location',
        'https://portal.example.ca/login?error=invalid_redirect_uri',
      );
    expect(auth.createSession).not.toHaveBeenCalled();
  });

  it('does not use the saved redirect when the OAuth state does not match', async () => {
    const cookie = encodeURIComponent(
      JSON.stringify({
        state: 'expected',
        codeVerifier: 'verifier',
        redirectUri: 'https://portal.example.ca/dashboard',
      }),
    );
    await request(app.getHttpServer() as Server)
      .get('/cydb/auth/callback')
      .query({ code: 'code', state: 'wrong' })
      .set('Cookie', `cydb_pkce=${cookie}`)
      .expect(302)
      .expect(
        'Location',
        'https://portal.example.ca/login?error=state_mismatch',
      );
    expect(auth.createSession).not.toHaveBeenCalled();
  });
});
