import { Pool } from "pg";

// Single shared pool across hot-reloads in dev.
const globalForPg = globalThis as unknown as { pgPool?: Pool };

export const pool =
  globalForPg.pgPool ??
  new Pool({
    connectionString:
      process.env.DATABASE_URL ??
      "postgresql://pictest:pictest@localhost:5432/pictest",
    max: 10,
  });

if (process.env.NODE_ENV !== "production") globalForPg.pgPool = pool;

export async function query<T extends Record<string, unknown> = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const res = await pool.query(text, params);
  return res.rows as T[];
}

/** A `query`-shaped function bound to one connection inside a transaction. */
export type Tx = <T extends Record<string, unknown> = Record<string, unknown>>(
  text: string,
  params?: unknown[],
) => Promise<T[]>;

/**
 * Run `fn` inside a single transaction, committing on return and rolling back on
 * throw. The callback gets its own `query` bound to the checked-out client —
 * using the pool-level `query` inside it would silently run on a *different*
 * connection, outside the transaction.
 *
 * Needed wherever a half-finished write would leave the data incoherent: moving
 * a folder between events, for instance, has to relocate the folder, its photos
 * and their face embeddings together, or selfie search starts returning photos
 * from the wrong gallery.
 */
export async function withTransaction<R>(fn: (tx: Tx) => Promise<R>): Promise<R> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const tx: Tx = async (text, params = []) =>
      (await client.query(text, params)).rows as never;
    const result = await fn(tx);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
