import { loadConfig } from '../server/config.js';
import { createDb } from '../server/db.js';
import { migrate } from '../server/migrate.js';

const db = createDb(loadConfig().db, { connectionLimit: 1 });
try {
  const applied = await migrate(db);
  console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Nothing to apply.');
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await db.close();
}
