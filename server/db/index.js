// Opens the SQLite file and makes sure the schema exists.
// Uses Node's BUILT-IN sqlite module (node:sqlite), so there is nothing to
// compile and `npm install` can never fail on a native addon.
// The small wrapper below keeps the same API the rest of the project uses
// (db.prepare(...).get/all/run, db.exec, db.pragma, db.transaction).
const fs = require('fs');
const path = require('path');
const config = require('../config');

let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (e) {
  console.error('\nRYDO needs Node.js 22.13 or newer (it uses the built-in SQLite).');
  console.error('You are running Node ' + process.version + '. Please update from https://nodejs.org\n');
  process.exit(1);
}

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });

const raw = new DatabaseSync(config.dbPath);

const db = {
  raw,
  exec: (sql) => raw.exec(sql),
  pragma: (str) => raw.exec('PRAGMA ' + str),
  prepare: (sql) => raw.prepare(sql),
  transaction: (fn) => (...args) => {
    raw.exec('BEGIN');
    try {
      const result = fn(...args);
      raw.exec('COMMIT');
      return result;
    } catch (err) {
      raw.exec('ROLLBACK');
      throw err;
    }
  },
  close: () => raw.close(),
};

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
db.exec(schema);

module.exports = db;
