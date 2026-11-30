import { ConfigService } from '@nestjs/config';
import { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { AgencyLoginService } from '../agency-login.service';
import { AgencyKongAuthStrategy } from '../strategies/agency-kong-auth.strategy';
import { AgencySessionService } from '../agency-session.service';

const logger = {
  setContext: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
} as unknown as PinoLogger;
const config = new ConfigService({ FRONTEND_URL: 'http://localhost:5173' });
const session = {
  start: jest.fn(),
  end: jest.fn(),
} as unknown as AgencySessionService;
const strategy = new AgencyKongAuthStrategy(
  new AgencyLoginService(config, logger, session),
);
const encode = (o: unknown) =>
  Buffer.from(JSON.stringify(o)).toString('base64');
const claims = {
  preferred_username: '0bf4843f9bf2423abb2a5aa88b725d89@bceidbusiness',
  bceid_user_guid: '0BF4843F9BF2423ABB2A5AA88B725D89',
  bceid_business_guid: 'A1B2C3D4E5F60718293A4B5C6D7E8F90',
};

const run = async (headers: Record<string, unknown>) => {
  const res = { redirect: jest.fn() };
  await strategy.handleCallback(
    { headers } as unknown as Request,
    res as unknown as Response,
  );
  return res.redirect.mock.calls[0][0] as string;
};

describe('AgencyKongAuthStrategy', () => {
  it('valid Business BCeID X-Userinfo lands on /agency/dashboard', async () => {
    expect(await run({ 'x-userinfo': encode(claims) })).toBe(
      'http://localhost:5173/agency/dashboard',
    );
  });

  it.each([
    ['missing header', {}, 'auth_failed'],
    [
      'repeated header',
      { 'x-userinfo': [encode(claims), encode(claims)] },
      'auth_failed',
    ],
    ['undecodable header', { 'x-userinfo': 'not-json' }, 'invalid_identity'],
    [
      'BCSC identity (e.g. a caregiver Kong session)',
      { 'x-userinfo': encode({ sub: 'abc', preferred_username: 'abc@bcsc' }) },
      'invalid_identity',
    ],
  ])('%s is rejected', async (_l, headers, code) => {
    expect(await run(headers)).toBe(
      `http://localhost:5173/agency?error=${code}`,
    );
  });

  it('never logs header contents', async () => {
    await run({ 'x-userinfo': 'not-json' });
    expect(JSON.stringify((logger.warn as jest.Mock).mock.calls)).not.toContain(
      'not-json',
    );
  });
});
