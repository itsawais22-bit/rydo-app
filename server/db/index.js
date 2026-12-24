// PostgreSQL (Neon) database connection & helper wrapper.
const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

const connectionString = process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED;

if (!connectionString) {
  console.warn('[RYDO] DATABASE_URL is not set. Database queries will fail until it is configured.');
}

const pool = new Pool({
  connectionString,
  ssl: connectionString && !connectionString.includes('localhost') && !connectionString.includes('127.0.0.1')
    ? { rejectUnauthorized: false }
    : false,
  max: 10,
});

function toPgSql(sql) {
  let i = 0;
  return sql
    .replace(/datetime\('now'\)/gi, 'NOW()::text')
    .replace(/\?/g, () => `$${++i}`);
}

async function query(sql, params = []) {
  return pool.query(toPgSql(sql), params);
}

async function get(sql, params = []) {
  const res = await query(sql, params);
  return res.rows[0] || undefined;
}

async function all(sql, params = []) {
  const res = await query(sql, params);
  return res.rows;
}

async function run(sql, params = []) {
  const trimmed = sql.trim();
  const isInsert = /^INSERT\s+/i.test(trimmed);
  const hasReturning = /\bRETURNING\b/i.test(trimmed);
  let pgSql = toPgSql(trimmed);
  if (isInsert && !hasReturning) {
    pgSql += ' RETURNING id';
  }
  const res = await pool.query(pgSql, params);
  return {
    changes: res.rowCount,
    lastInsertRowid: res.rows && res.rows[0] && res.rows[0].id !== undefined ? res.rows[0].id : undefined,
    rows: res.rows,
  };
}

async function exec(sql) {
  return pool.query(sql);
}

async function initSchema() {
  const schema = fs.readFileSync(path.join(__dirname, 'schema.pg.sql'), 'utf8');
  await pool.query(schema);
}

function transaction(fn) {
  return async (...args) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(...args);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  };
}

module.exports = {
  pool,
  query,
  get,
  all,
  run,
  exec,
  initSchema,
  transaction,
  close: () => pool.end(),
};
