const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9]{7,15}$/;

function isEmail(v) {
  return typeof v === 'string' && EMAIL_RE.test(v.trim());
}

function isPhone(v) {
  return typeof v === 'string' && PHONE_RE.test(v.trim());
}

function isStrongEnoughPassword(v) {
  return typeof v === 'string' && v.length >= 6;
}

/** Collects every missing/invalid field into one readable message instead of
 * failing on the first problem, so the client can show it all at once. */
function firstMissing(body, fields) {
  const missing = fields.filter((f) => body[f] === undefined || body[f] === null || body[f] === '');
  return missing.length ? `Missing required field${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}` : null;
}

module.exports = { isEmail, isPhone, isStrongEnoughPassword, firstMissing };
