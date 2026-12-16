import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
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
