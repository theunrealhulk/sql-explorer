import sql from 'mssql';

const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const sharedPools = new Map<string, Promise<sql.ConnectionPool>>();

// Opens a dedicated pool the caller must close. Use it when the session state may
// change (USE, SET, temp tables), so it can't leak into other requests.
export async function openPool(
  connectionString: string,
  overrides: { requestTimeout?: number; pool?: Partial<NonNullable<sql.config['pool']>> } = {}
): Promise<sql.ConnectionPool> {
  const config = sql.ConnectionPool.parseConnectionString(connectionString);
  config.pool = { idleTimeoutMillis: IDLE_TIMEOUT_MS, ...config.pool, ...overrides.pool };
  if (overrides.requestTimeout) config.requestTimeout = overrides.requestTimeout;
  const pool = new sql.ConnectionPool(config);
  await pool.connect();
  return pool;
}

// One long-lived pool per connection string, to avoid logging in on every request.
export function getPool(connectionString: string): Promise<sql.ConnectionPool> {
  let shared = sharedPools.get(connectionString);
  if (!shared) {
    shared = openPool(connectionString).then(pool => {
      // Callers may close() what they get; a shared pool has to stay open.
      pool.close = (async () => {}) as typeof pool.close;
      return pool;
    });
    shared.catch(() => sharedPools.delete(connectionString));
    sharedPools.set(connectionString, shared);
  }
  return shared;
}
