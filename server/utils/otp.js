const crypto = require('crypto');

/** 6-digit numeric code, used for signup verification and ride-start confirmation. */
function generateOtp() {
  return String(crypto.randomInt(100000, 1000000));
}

/** URL-safe random token, used for password-reset links. */
function generateToken() {
  return crypto.randomBytes(24).toString('hex');
}

function minutesFromNow(minutes) {
  return new Date(Date.now() + minutes * 60 * 1000).toISOString();
}

function isExpired(isoString) {
  return new Date(isoString).getTime() < Date.now();
}

module.exports = { generateOtp, generateToken, minutesFromNow, isExpired };
