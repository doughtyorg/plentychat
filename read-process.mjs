// A read process for read-pool.mjs: runs read-only queries on its own SQLite connection so a slow one never
// blocks the server's thread. The server can stop it at any moment (a time limit, a closed request); it only
// reads, so nothing is lost.
import { DatabaseSync } from 'node:sqlite';
import { registerSqlFunctions } from './read-sql-functions.mjs';

const [filename] = process.argv.slice(2);
const db = new DatabaseSync(filename, { readOnly: true });
db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 5000;');
registerSqlFunctions(db);

const statements = new Map();
function prepare(sql) {
  let statement = statements.get(sql);
  if (!statement) {
    statement = db.prepare(sql);
    if (statements.size >= 200) statements.delete(statements.keys().next().value);
    statements.set(sql, statement);
  }
  return statement;
}

const read = (mode, sql, args) => mode === 'get' ? prepare(sql).get(...args) : prepare(sql).all(...args);

process.on('message', ({ id, mode, sql, args, steps }) => {
  try {
    let result;
    if (mode === 'batch') {
      // One read transaction, so every step sees the same commit.
      db.exec('BEGIN');
      try {
        result = steps.map(step => read(step.mode, step.sql, step.args));
      } finally {
        db.exec('COMMIT');
      }
    } else {
      result = read(mode, sql, args);
    }
    process.send({ id, result });
  } catch (error) {
    process.send({ id, error: { message: error.message, code: error.code, errcode: error.errcode, errstr: error.errstr } });
  }
});
// The server went away (it stopped, or crashed): nothing is waiting for an answer.
process.on('disconnect', () => process.exit(0));
process.send({ ready: true });
