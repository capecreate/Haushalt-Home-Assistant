import { DatabaseSync } from 'node:sqlite';

export function createStore(path) {
  const database = new DatabaseSync(path);
  database.exec('CREATE TABLE IF NOT EXISTS household (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, data TEXT NOT NULL)');
  const read = database.prepare('SELECT revision, data FROM household WHERE id = 1');
  const insert = database.prepare('INSERT OR IGNORE INTO household VALUES (1, 1, ?)');
  const replace = database.prepare('UPDATE household SET revision = revision + 1, data = ? WHERE id = 1 AND revision = ?');

  return {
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
