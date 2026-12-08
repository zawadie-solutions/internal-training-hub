import mysql from 'mysql2/promise';

export function createDb(dbConfig, poolOptions = {}) {
  const pool = mysql.createPool({
    ...dbConfig,
    connectionLimit: 5, // shared hosting: keep pools small
    // Each IN list length is its own statement, and the server counts open ones against a limit shared by everyone.
    maxPreparedStatements: 100, // per connection; the least recently used is closed
    charset: 'utf8mb4',
    timezone: 'Z',
    ...poolOptions,
  });
  // So that column defaults and NOW() are UTC too.
  pool.pool.on('connection', (connection) => connection.query("SET time_zone = '+00:00'"));

  return {
    pool,
    async query(sql, params = []) {
      const [result] = await pool.execute(sql, params);
      return result;
    },
    /** Runs work(tx) in one transaction. tx.query works like db.query. */
    async transaction(work) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const tx = {
          async query(sql, params = []) {
            const [result] = await connection.execute(sql, params);
            return result;
          },
        };
        const value = await work(tx);
        await connection.commit();
        return value;
      } catch (err) {
        await connection.rollback();
        throw err;
      } finally {
        connection.release();
      }
    },
    close: () => pool.end(),
  };
}
