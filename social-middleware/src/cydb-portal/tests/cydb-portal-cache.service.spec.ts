import { CydbPortalCacheService, nonEmpty } from '../cydb-portal-cache.service';

const redis = {
  get: jest.fn(),
  set: jest.fn(),
  del: jest.fn(),
  scanStream: jest.fn(),
  on: jest.fn(),
  disconnect: jest.fn(),
};
const RedisMock = jest.fn(() => redis);

/** An async-iterable of key batches, like ioredis scanStream */
const streamOf = (...batches: string[][]) => ({
  [Symbol.asyncIterator]: () => {
    const queue = [...batches];
    return {
      next: () =>
        Promise.resolve(
          queue.length > 0
            ? { done: false as const, value: queue.shift()! }
            : { done: true as const, value: undefined },
        ),
    };
  },
});
jest.mock('ioredis', () => ({
  __esModule: true,
  default: function (...args: unknown[]) {
    return (RedisMock as unknown as (...a: unknown[]) => unknown)(...args);
  },
}));

describe('CydbPortalCacheService', () => {
  const env: Record<string, string> = {};
  const configService = { get: jest.fn((key: string) => env[key]) };
  const logger = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn() };
  const build = () =>
    new CydbPortalCacheService(configService as never, logger as never);

  beforeEach(() => {
    jest.clearAllMocks();
    for (const key of Object.keys(env)) delete env[key];
    env.REDIS_HOST = 'redis';
    env.REDIS_PORT = '6379';
    env.REDIS_PASSWORD = 'pw';
    redis.get.mockResolvedValue(null);
    redis.set.mockResolvedValue('OK');
    redis.del.mockResolvedValue(1);
  });

  it('connects with the shared Redis settings and fails fast when Redis is down', () => {
    build();

    expect(RedisMock).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'redis',
        port: 6379,
        password: 'pw',
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
      }),
    );
  });

  it('returns the cached value without loading', async () => {
    redis.get.mockResolvedValue(JSON.stringify({ value: ['x'] }));
    const load = jest.fn();

    expect(await build().remember('k', load)).toEqual(['x']);
    expect(load).not.toHaveBeenCalled();
  });

  it('loads on a miss and stores the result with the default 5 minute TTL', async () => {
    const load = jest.fn().mockResolvedValue('c-1');

    expect(await build().remember('k', load)).toBe('c-1');
    expect(redis.set).toHaveBeenCalledWith(
      'k',
      JSON.stringify({ value: 'c-1' }),
      'PX',
      300000,
    );
  });

  it('uses the configured TTL, and an invalid one falls back to 5 minutes', async () => {
    env.CYDB_PORTAL_CACHE_TTL_MS = '60000';
    await build().remember('k', () => Promise.resolve(1));
    expect(redis.set).toHaveBeenLastCalledWith(
      'k',
      expect.any(String),
      'PX',
      60000,
    );

    env.CYDB_PORTAL_CACHE_TTL_MS = 'soon';
    await build().remember('k2', () => Promise.resolve(1));
    expect(redis.set).toHaveBeenLastCalledWith(
      'k2',
      expect.any(String),
      'PX',
      300000,
    );
  });

  it('is off, without connecting to Redis, when the TTL is 0', async () => {
    env.CYDB_PORTAL_CACHE_TTL_MS = '0';
    const load = jest.fn().mockResolvedValue('v');
    const cache = build();

    expect(await cache.remember('k', load)).toBe('v');
    expect(await cache.remember('k', load)).toBe('v');
    expect(load).toHaveBeenCalledTimes(2);
    expect(RedisMock).not.toHaveBeenCalled();
    await expect(cache.invalidateUser('c-1')).resolves.toBeUndefined();
  });

  it('does not store what shouldCache rejects, such as empty lists or no contact', async () => {
    const cache = build();

    expect(
      await cache.remember('a', () => Promise.resolve([]), nonEmpty),
    ).toEqual([]);
    expect(
      await cache.remember('b', () => Promise.resolve(undefined)),
    ).toBeUndefined();
    expect(
      await cache.remember(
        'c',
        () => Promise.resolve(''),
        (v) => !!v,
      ),
    ).toBe('');
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('does not store anything when the load throws', async () => {
    const error = new Error('denied');

    await expect(
      build().remember('k', () => Promise.reject(error)),
    ).rejects.toBe(error);
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('shares one load between concurrent calls for the same key', async () => {
    let release!: (value: string) => void;
    const load = jest.fn(
      () => new Promise<string>((resolve) => (release = resolve)),
    );
    const cache = build();

    const first = cache.remember('k', load);
    const second = cache.remember('k', load);
    await new Promise((resolve) => setImmediate(resolve));
    release('v');

    expect(await Promise.all([first, second])).toEqual(['v', 'v']);
    expect(load).toHaveBeenCalledTimes(1);

    // The in-flight entry is gone afterwards, so the next miss loads again
    await cache.remember('k', jest.fn().mockResolvedValue('w'));
    expect(redis.get).toHaveBeenCalledTimes(2);
  });

  it('treats Redis read and write failures, and corrupt entries, as misses', async () => {
    const cache = build();
    const load = jest.fn().mockResolvedValue('v');

    redis.get.mockRejectedValueOnce(new Error('down'));
    expect(await cache.remember('a', load)).toBe('v');

    redis.get.mockResolvedValueOnce('not json');
    expect(await cache.remember('b', load)).toBe('v');

    redis.set.mockRejectedValueOnce(new Error('down'));
    expect(await cache.remember('c', load)).toBe('v');

    expect(load).toHaveBeenCalledTimes(3);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('builds namespaced keys and hashes values it is asked to hide', () => {
    const cache = build();

    expect(cache.key('access', 'u-1', 'c-1')).toBe(
      'cydb:portal:v1:access:u-1:c-1',
    );
    expect(cache.hash('bcsc-id')).toMatch(/^[0-9a-f]{64}$/);
    expect(cache.hash('bcsc-id')).not.toContain('bcsc-id');
    expect(cache.hash('a')).not.toBe(cache.hash('b'));
  });

  it("removes every key of one user and nothing else's", async () => {
    redis.scanStream.mockImplementation(({ match }: { match: string }) =>
      streamOf(
        match.endsWith(':c-1')
          ? ['cydb:portal:v1:cases:c-1']
          : ['cydb:portal:v1:access:c-1:kid-1'],
      ),
    );

    await build().invalidateUser('c-1');

    expect(redis.scanStream).toHaveBeenCalledWith(
      expect.objectContaining({ match: 'cydb:portal:v1:*:c-1' }),
    );
    expect(redis.scanStream).toHaveBeenCalledWith(
      expect.objectContaining({ match: 'cydb:portal:v1:*:c-1:*' }),
    );
    expect(redis.del).toHaveBeenCalledWith('cydb:portal:v1:cases:c-1');
    expect(redis.del).toHaveBeenCalledWith('cydb:portal:v1:access:c-1:kid-1');
  });

  it('logs instead of throwing when invalidation fails, and disconnects on shutdown', async () => {
    redis.scanStream.mockImplementation(() => {
      throw new Error('down');
    });
    const cache = build();

    await expect(cache.invalidateUser('c-1')).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalled();

    cache.onModuleDestroy();
    expect(redis.disconnect).toHaveBeenCalled();
  });
});
