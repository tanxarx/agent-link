// A test's own connection to a Store's database file, never the Store's (private) handle: to read what the Store does
// not expose, or to force a state a test needs. Writes wait for the daemon's BEGIN IMMEDIATE instead of failing BUSY.
import { DatabaseSync } from 'node:sqlite';

export function open(file, { write = false } = {}) {
  const db = new DatabaseSync(file, { readOnly: !write });
  db.exec('PRAGMA busy_timeout=2000');
  return db;
}
/** One statement on a fresh connection, closed afterwards. */
export function write(file, sql, ...args) { const db = open(file, { write: true }); try { return db.prepare(sql).run(...args); } finally { db.close(); } }
export function read(file, sql, ...args) { const db = open(file); try { return db.prepare(sql).all(...args); } finally { db.close(); } }
/** Makes the database refuse every answer's row, as a storage failure would, until the returned function is called. */
export function refuseAnswers(file) {
  write(file, "CREATE TRIGGER refuse_answers BEFORE INSERT ON messages WHEN NEW.in_reply_to IS NOT NULL BEGIN SELECT RAISE(ABORT,'storage failed'); END");
  return () => write(file, 'DROP TRIGGER refuse_answers');
}
