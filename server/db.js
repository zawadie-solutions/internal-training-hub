import mysql from 'mysql2/promise';

export function createDb(dbConfig, poolOptions = {}) {
  const pool = mysql.createPool({
    ...dbConfig,
    connectionLimit: 5, // shared hosting: keep pools small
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
    close: () => pool.end(),
  };
}
