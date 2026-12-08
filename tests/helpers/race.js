import mysql from 'mysql2/promise';

// Connections of this database that have been in a locking read for over 50 ms: before the gate opens, the only thing
// such a read can wait for is the gate. The process list is read live; information_schema.innodb_trx is not (InnoDB
// serves it from a cache that is refreshed only when nobody, on the whole server, read it in the last 100 ms).
const WAITING = `SELECT COUNT(*) AS n FROM information_schema.processlist
  WHERE DB = DATABASE() AND ID <> CONNECTION_ID() AND TIME_MS > 50
    AND (INFO LIKE '%FOR UPDATE%' OR INFO LIKE '%LOCK IN SHARE MODE%' OR INFO LIKE ?)`;

/**
 * Lets requests race from one known point instead of hoping that random timing makes them overlap.
 *
 * `locks` are [sql, params] pairs that lock the rows the requests lock first. They are held on a connection of their
 * own (not the app's pool, which the requests need) until every request is waiting for them or has already answered,
 * and are then released at once, so the requests run their transactions side by side. With `inOrder`, each request is
 * sent only once the one before it is waiting, so they queue for the first lock, and get it, in the order given.
 * `alsoWaiting` is a LIKE pattern for another statement that can only be waiting for those locks, for example an insert
 * whose foreign key needs a held row. Resolves to the answers, in the order of `sends`.
 */
export async function race(dbConfig, locks, sends, { inOrder = false, timeoutMs = 20_000, alsoWaiting = '' } = {}) {
  const gate = await mysql.createConnection(dbConfig);
  const answers = [];
  let answered = 0;
  const start = (send) => {
    const answer = Promise.resolve(send());
    answer.then(() => { answered += 1; }, () => { answered += 1; });
    answers.push(answer);
  };
  try {
    await gate.beginTransaction();
    for (const [sql, params = []] of locks) await gate.execute(sql, params);
    const deadline = Date.now() + timeoutMs;
    const waitFor = async (count) => {
      for (;;) {
        const [[{ n }]] = await gate.query(WAITING, [alsoWaiting]);
        if (Number(n) + answered >= count) return;
        if (Date.now() > deadline) {
          const [list] = await gate.query('SELECT ID, COMMAND, STATE, TIME_MS, INFO FROM information_schema.processlist WHERE DB = DATABASE()');
          throw new Error(`race: ${Number(n)} of ${count} requests reached the gate in time ${JSON.stringify(list)}`);
        }
        await new Promise((resolve) => { setTimeout(resolve, 20); });
      }
    };
    if (inOrder) {
      for (const [index, send] of sends.entries()) { start(send); await waitFor(index + 1); }
    } else {
      sends.forEach(start);
      await waitFor(sends.length);
    }
    await gate.commit();
  } finally {
    await gate.end();   // a failed gate rolls back, so nothing stays locked
  }
  return Promise.all(answers);
}
