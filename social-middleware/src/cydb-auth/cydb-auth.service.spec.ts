import { Request, Response } from 'express';
import * as jwt from 'jsonwebtoken';
import { CydbAuthService } from './cydb-auth.service';

const PORTAL_SECRET = 'portal-test-secret';
const CAREGIVER_SECRET = 'caregiver-test-secret';

describe('CydbAuthService', () => {
  const env: Record<string, string> = {
    PORTAL_JWT_SECRET: PORTAL_SECRET,
    JWT_SECRET: CAREGIVER_SECRET,
    NODE_ENV: 'test',
    CYDB_FRONTEND_URL: 'http://localhost:5174/',
  };
  const configService = {
    get: jest.fn((key: string, def?: string) => env[key] ?? def),
  };
  const siebel = { getContactByBcscId: jest.fn() };
  const blacklist = {
    isBlacklisted: jest.fn().mockResolvedValue(false),
    blacklist: jest.fn().mockResolvedValue(undefined),
    blacklistOnce: jest.fn().mockResolvedValue(true),
  };
  const logger = { setContext: jest.fn(), info: jest.fn(), error: jest.fn() };

  let service: CydbAuthService;

  const res = () =>
    ({ cookie: jest.fn(), clearCookie: jest.fn() }) as unknown as Response & {
      cookie: jest.Mock;
      clearCookie: jest.Mock;
    };
  const reqWith = (cookies: Record<string, string>) =>
    ({ cookies, headers: {} }) as unknown as Request;
  const user = { sub: 'bcsc-1', email: 'a@b.ca', name: 'A B' };

  beforeEach(() => {
    jest.clearAllMocks();
    blacklist.isBlacklisted.mockReset().mockResolvedValue(false);
    blacklist.blacklist.mockReset().mockResolvedValue(undefined);
    blacklist.blacklistOnce.mockReset().mockResolvedValue(true);
    service = new CydbAuthService(
      configService as never,
      siebel as never,
      blacklist as never,
      logger as never,
    );
  });

  it('is disabled without CYDB_FRONTEND_URL and trims a trailing slash otherwise', () => {
    expect(service.frontendUrl).toBe('http://localhost:5174');
    delete env.CYDB_FRONTEND_URL;
    expect(service.frontendUrl).toBeNull();
    env.CYDB_FRONTEND_URL = 'http://localhost:5174/';
  });

  it('accepts users with no address or birthdate', () => {
    expect(
      service.parseUserInfo({ sub: 's', given_names: 'A', family_name: 'B' }),
    ).toEqual({ sub: 's', email: '', name: 'A B' });
    expect(() => service.parseUserInfo({ email: 'x@y.ca' })).toThrow();
  });

  it('stores the matched ICM contact in a cydb_session cookie', async () => {
    siebel.getContactByBcscId.mockResolvedValue({ Id: '1-ABC' });
    const response = res();

    await service.createSession(user, response);

    const [name, token, options] = response.cookie.mock.calls[0] as [
      string,
      string,
      Record<string, unknown>,
    ];
    expect(name).toBe('cydb_session');
    expect(options.httpOnly).toBe(true);
    const payload = await service.verifySession(reqWith({ [name]: token }));
    expect(payload?.contactId).toBe('1-ABC');
  });

  it('still logs in when ICM contact matching fails', async () => {
    siebel.getContactByBcscId.mockRejectedValue(new Error('siebel down'));
    const response = res();

    await service.createSession(user, response);

    const token = (response.cookie.mock.calls[0] as string[])[1];
    const payload = await service.verifySession(
      reqWith({ cydb_session: token }),
    );
    expect(payload?.sub).toBe('bcsc-1');
    expect(payload?.contactId).toBeUndefined();
  });

  it('rejects caregiver tokens, tokens without the portal audience, and revoked tokens', async () => {
    const caregiverToken = jwt.sign(
      { ...user, userId: 'u1', jti: 'j1' },
      CAREGIVER_SECRET,
    );
    expect(
      await service.verifySession(reqWith({ cydb_session: caregiverToken })),
    ).toBeNull();

    const noAudienceToken = jwt.sign({ ...user, jti: 'j2' }, PORTAL_SECRET);
    expect(
      await service.verifySession(reqWith({ cydb_session: noAudienceToken })),
    ).toBeNull();

    siebel.getContactByBcscId.mockResolvedValue(null);
    const response = res();
    await service.createSession(user, response);
    const token = (response.cookie.mock.calls[0] as string[])[1];
    blacklist.isBlacklisted.mockResolvedValue(true);
    expect(
      await service.verifySession(reqWith({ cydb_session: token })),
    ).toBeNull();
  });

  it('logout blacklists the token and clears only portal cookies', async () => {
    siebel.getContactByBcscId.mockResolvedValue(null);
    const created = res();
    await service.createSession(user, created);
    const token = (created.cookie.mock.calls[0] as string[])[1];

    const response = res();
    await service.endSession(reqWith({ cydb_session: token }), response);

    expect(blacklist.blacklist).toHaveBeenCalledTimes(1);
    const cleared = response.clearCookie.mock.calls.map((c) => c[0] as string);
    expect(cleared).toEqual(['cydb_session', 'cydb_refresh', 'cydb_id_token']);
  });

  it('rotates refresh tokens, rejects replay, and revokes the family on logout', async () => {
    const revoked = new Set<string>();
    blacklist.isBlacklisted.mockImplementation((id: string) =>
      Promise.resolve(revoked.has(id)),
    );
    blacklist.blacklist.mockImplementation((id: string) => {
      revoked.add(id);
      return Promise.resolve();
    });
    blacklist.blacklistOnce.mockImplementation((id: string) => {
      if (revoked.has(id)) return Promise.resolve(false);
      revoked.add(id);
      return Promise.resolve(true);
    });
    siebel.getContactByBcscId.mockResolvedValue({ Id: 'contact-1' });
    const created = res();
    await service.createSession(user, created);
    const originalSession = created.cookie.mock.calls[0][1] as string;
    const originalRefresh = created.cookie.mock.calls[1][1] as string;
    const refreshRequest = reqWith({ cydb_refresh: originalRefresh });
    const rotated = res();

    expect(await service.refreshSession(refreshRequest, rotated)).toBe(true);
    expect(await service.refreshSession(refreshRequest, res())).toBe(false);
    const newSession = rotated.cookie.mock.calls[0][1] as string;
    const newRefresh = rotated.cookie.mock.calls[1][1] as string;
    expect(newRefresh).not.toBe(originalRefresh);
    expect(
      (await service.verifySession(reqWith({ cydb_session: newSession })))
        ?.contactId,
    ).toBe('contact-1');
    expect(siebel.getContactByBcscId).toHaveBeenCalledTimes(1);

    await service.endSession(
      reqWith({ cydb_session: originalSession, cydb_refresh: originalRefresh }),
      res(),
    );
    expect(
      await service.verifySession(reqWith({ cydb_session: newSession })),
    ).toBeNull();
    expect(
      await service.refreshSession(
        reqWith({ cydb_refresh: newRefresh }),
        res(),
      ),
    ).toBe(false);
  });

  it('rejects missing, invalid, expired and wrong-audience refresh tokens', async () => {
    jest.useFakeTimers();
    try {
      siebel.getContactByBcscId.mockResolvedValue(null);
      const created = res();
      await service.createSession(user, created);
      const session = created.cookie.mock.calls[0][1] as string;
      const refresh = created.cookie.mock.calls[1][1] as string;
      expect(await service.refreshSession(reqWith({}), res())).toBe(false);
      expect(
        await service.refreshSession(
          reqWith({ cydb_refresh: 'invalid' }),
          res(),
        ),
      ).toBe(false);
      expect(
        await service.refreshSession(reqWith({ cydb_refresh: session }), res()),
      ).toBe(false);
      expect(
        await service.verifySession(reqWith({ cydb_session: refresh })),
      ).toBeNull();
      jest.advanceTimersByTime(30 * 60 * 1000);
      expect(
        await service.refreshSession(reqWith({ cydb_refresh: refresh }), res()),
      ).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('surfaces blacklist failures rather than accepting a refresh', async () => {
    siebel.getContactByBcscId.mockResolvedValue(null);
    const created = res();
    await service.createSession(user, created);
    blacklist.isBlacklisted.mockRejectedValue(new Error('redis unavailable'));
    await expect(
      service.refreshSession(
        reqWith({ cydb_refresh: created.cookie.mock.calls[1][1] as string }),
        res(),
      ),
    ).rejects.toThrow('redis unavailable');
  });

  it('revokes the refresh family on logout even without a session cookie', async () => {
    siebel.getContactByBcscId.mockResolvedValue(null);
    const created = res();
    await service.createSession(user, created);
    const refresh = created.cookie.mock.calls[1][1] as string;
    const payload = jwt.decode(refresh) as jwt.JwtPayload;

    await service.endSession(reqWith({ cydb_refresh: refresh }), res());
    expect(blacklist.blacklist).toHaveBeenCalledWith(
      payload.sessionId,
      expect.any(Number),
    );
  });

  it('continues to accept and revoke legacy sessions', async () => {
    const token = jwt.sign({ ...user, jti: 'legacy' }, PORTAL_SECRET, {
      audience: 'portal',
      expiresIn: 60,
    });
    const request = reqWith({ cydb_session: token });
    expect((await service.verifySession(request))?.sub).toBe(user.sub);
    await service.endSession(request, res());
    expect(blacklist.blacklist).toHaveBeenCalledWith(
      'legacy',
      expect.any(Number),
    );
  });

  it('limits rotated tokens to the ten-hour absolute session expiry', async () => {
    jest.useFakeTimers();
    try {
      siebel.getContactByBcscId.mockResolvedValue(null);
      const created = res();
      await service.createSession(user, created);
      let refresh = created.cookie.mock.calls[1][1] as string;
      const deadline = Math.floor(Date.now() / 1000) + 10 * 60 * 60;
      let latest = created;
      for (let i = 0; i < 20; i++) {
        jest.advanceTimersByTime(29 * 60 * 1000);
        latest = res();
        expect(
          await service.refreshSession(
            reqWith({ cydb_refresh: refresh }),
            latest,
          ),
        ).toBe(true);
        refresh = latest.cookie.mock.calls[1][1] as string;
      }
      const session = latest.cookie.mock.calls[0][1] as string;
      expect((jwt.decode(session) as jwt.JwtPayload).exp).toBe(deadline);
      expect((jwt.decode(refresh) as jwt.JwtPayload).exp).toBe(deadline);
      jest.advanceTimersByTime(20 * 60 * 1000);
      expect(
        await service.verifySession(reqWith({ cydb_session: session })),
      ).toBeNull();
      expect(
        await service.refreshSession(reqWith({ cydb_refresh: refresh }), res()),
      ).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });
});
