const jwt = require('jsonwebtoken');
const config = require('../config');
const db = require('../db');

/** Reads the bearer token, loads the user, and attaches it to req.user.
 * Rejects the request if the token is missing/invalid or the account has
 * been suspended by an admin. */
async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Sign in to continue.' });

  try {
    const payload = jwt.verify(token, config.jwtSecret);
    const user = await db.get('SELECT * FROM users WHERE id = ?', [payload.sub]);
    if (!user) return res.status(401).json({ error: 'Your session is no longer valid.' });
    if (user.status === 'suspended') {
      return res.status(403).json({ error: 'This account has been suspended.' });
    }
    delete user.password_hash;
    req.user = user;
    next();
  } catch {
    return res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user?.is_admin) return res.status(403).json({ error: 'Admin access only.' });
  next();
}

/** Guards driver-only actions (going online, responding to ride requests, etc.)
 * without requiring a second account — the same user just needs an approved
 * driver application first. */
function requireDriverEnabled(req, res, next) {
  if (!req.user?.is_driver_enabled) {
    return res.status(403).json({ error: 'Apply for Driver Mode and get approved first.' });
  }
  next();
}

module.exports = { requireAuth, requireAdmin, requireDriverEnabled };
