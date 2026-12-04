import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export function createStore(path) {
  const database = new DatabaseSync(path);
  database.exec('CREATE TABLE IF NOT EXISTS household (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, data TEXT NOT NULL)');
  database.exec('CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY, content BLOB NOT NULL)');
  database.exec('CREATE TABLE IF NOT EXISTS school_holidays (id INTEGER PRIMARY KEY, cache TEXT NOT NULL)');
  database.exec('CREATE TABLE IF NOT EXISTS push_claims (key TEXT PRIMARY KEY, claimed_at INTEGER NOT NULL)');
  database.exec('CREATE TABLE IF NOT EXISTS push_results (profile TEXT PRIMARY KEY, accepted INTEGER NOT NULL, time INTEGER NOT NULL, kind TEXT NOT NULL)');
  const readPushResult = database.prepare('SELECT accepted, time, kind FROM push_results WHERE profile = ?');
  const writePushResult = database.prepare('INSERT OR REPLACE INTO push_results VALUES (?, ?, ?, ?)');
  const claimPush = database.prepare('INSERT OR IGNORE INTO push_claims VALUES (?, ?)');
  const prunePush = database.prepare('DELETE FROM push_claims WHERE claimed_at < ?');
  const readHolidays = database.prepare('SELECT cache FROM school_holidays WHERE id = 1');
  const saveHolidays = database.prepare('INSERT OR REPLACE INTO school_holidays VALUES (1, ?)');
  const addAttachment = database.prepare('INSERT OR IGNORE INTO attachments VALUES (?, ?)');
  const readAttachment = database.prepare('SELECT content FROM attachments WHERE id = ?');
  const hasAttachment = database.prepare('SELECT 1 FROM attachments WHERE id = ?');
  const read = database.prepare('SELECT revision, data FROM household WHERE id = 1');
  const insert = database.prepare('INSERT OR IGNORE INTO household VALUES (1, 1, ?)');
  const replace = database.prepare('UPDATE household SET revision = revision + 1, data = ? WHERE id = 1 AND revision = ?');

  return {
    readPushResult(profile) {
      const row = readPushResult.get(profile);
      return row ? { ...row, accepted: Boolean(row.accepted) } : null;
    },
    recordPushResult(profile, accepted, time, kind) {
      writePushResult.run(profile, Number(accepted), time, kind);
    },
    claimPush(key, now) {
      return Boolean(claimPush.run(key, now).changes);
    },
    prunePushClaims(before) {
      prunePush.run(before);
    },
    readSchoolHolidays() {
      const row = readHolidays.get();
      return row ? JSON.parse(row.cache) : { years: {} };
    },
    writeSchoolHolidays(cache) {
      saveHolidays.run(JSON.stringify(cache));
    },
    addAttachment(content) {
      const id = createHash('sha256').update(content).digest('hex');
      addAttachment.run(id, content);
      return id;
    },
    readAttachment(id) {
      return readAttachment.get(id)?.content;
    },
    hasAttachment(id) {
      return Boolean(hasAttachment.get(id));
    },
    read() {
      const row = read.get();
      return row ? { revision: row.revision, data: JSON.parse(row.data) } : null;
    },
    write(revision, data) {
      const body = JSON.stringify(data);
      const result = revision === 0 ? insert.run(body) : replace.run(body, revision);
      return result.changes ? { revision: revision + 1, data } : null;
    },
    close() {
      database.close();
    },
  };
}
