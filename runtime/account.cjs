'use strict';

// Inspect or update the CloudSaver administrator with the official program's own
// sqlite3/bcrypt modules. Input arrives on stdin as JSON so the password never
// appears in the process arguments. Output is one JSON line without secrets.
const path = require('node:path');

const [appDirectory, databasePath] = process.argv.slice(2);
const reply = (value, code = 0) => {
  process.stdout.write(JSON.stringify(value) + '\n');
  process.exitCode = code;
};

const timestamp = () => {
  // Sequelize's SQLite format, e.g. 2026-12-11 10:56:12.683 +00:00
  return new Date().toISOString().replace('T', ' ').replace('Z', ' +00:00');
};

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  input += chunk;
  if (input.length > 4096) {
    reply({ok: false, error: 'input_too_large'}, 2);
    process.exit();
  }
});
process.stdin.on('end', () => {
  let request;
  try {
    if (!path.isAbsolute(appDirectory || '') || !path.isAbsolute(databasePath || '')) throw new Error();
    request = JSON.parse(input);
    if (!request || typeof request !== 'object') throw new Error();
  } catch {
    reply({ok: false, error: 'invalid_request'}, 2);
    return;
  }
  const sqlite3 = require(path.join(appDirectory, 'node_modules/sqlite3'));
  const database = new sqlite3.Database(databasePath, sqlite3.OPEN_READWRITE, (openError) => {
    if (openError) {
      reply({ok: false, error: 'database_unavailable'}, 1);
      return;
    }
    database.configure('busyTimeout', 15000);
    const finish = (value, code) => database.close(() => reply(value, code));
    if (request.action === 'inspect') {
      database.all(
        "SELECT username FROM users WHERE role = 1 AND deletedAt IS NULL ORDER BY id",
        (error, rows) => {
          if (error) return finish({ok: false, error: 'database_error'}, 1);
          database.get('SELECT AdminUserCode AS code FROM global_settings ORDER BY id LIMIT 1', (settingsError, row) => {
            if (settingsError) return finish({ok: false, error: 'database_error'}, 1);
            finish({ok: true, administrators: rows.map((item) => item.username),
              adminCode: row && row.code !== null && row.code !== undefined ? String(row.code) : null}, 0);
          });
        });
      return;
    }
    if (request.action === 'close_registration') {
      database.run("UPDATE global_settings SET registrationMode = 'closed', updatedAt = ?", [timestamp()],
        (error) => finish(error ? {ok: false, error: 'database_error'} : {ok: true}, error ? 1 : 0));
      return;
    }
    if (request.action !== 'update' || typeof request.target !== 'string'
        || typeof request.username !== 'string' || typeof request.password !== 'string') {
      finish({ok: false, error: 'invalid_request'}, 2);
      return;
    }
    const bcrypt = require(path.join(appDirectory, 'node_modules/bcrypt'));
    bcrypt.hash(request.password, 10).then((hash) => {
      database.run(
        "UPDATE users SET username = ?, password = ?, status = 'active', disabledAt = NULL, disabledBy = NULL, "
        + 'updatedAt = ? WHERE username = ? AND role = 1 AND deletedAt IS NULL',
        [request.username, hash, timestamp(), request.target],
        function updated(error) {
          if (error) {
            finish({ok: false, error: error.code === 'SQLITE_CONSTRAINT' ? 'username_taken' : 'database_error'}, 1);
          } else if (this.changes !== 1) {
            finish({ok: false, error: 'administrator_not_found'}, 1);
          } else {
            finish({ok: true}, 0);
          }
        });
    }, () => finish({ok: false, error: 'hash_failed'}, 1));
  });
});
