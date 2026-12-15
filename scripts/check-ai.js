import { createAi } from '../server/ai/provider.js';
import { loadConfig } from '../server/config.js';
import { createDb } from '../server/db.js';
import { checkAi } from '../server/services/checks.js';

// npm run check:ai: one real, small OpenAI call with the settings in .env (spec section 9). It costs a fraction of a cent.
let db;
try {
  const config = loadConfig();
  db = createDb(config.db, { connectionLimit: 1 });
  const { ok, message } = await checkAi({ ai: createAi(config), db });
  console.log(`[check:ai] ${ok ? 'OK' : 'FAILED'}: ${message}`);
  if (!ok) process.exitCode = 1;
} catch (err) {
  console.error(`[check:ai] ${err.message}`);
  process.exitCode = 1;
} finally {
  await db?.close();
}
