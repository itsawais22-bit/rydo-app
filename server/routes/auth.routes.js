const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../db');
const config = require('../config');
const { asyncHandler } = require('../middleware/errorHandler');
const { requireAuth } = require('../middleware/auth');
const { isEmail, isPhone, isStrongEnoughPassword, firstMissing } = require('../utils/validators');
const { generateOtp, generateToken, minutesFromNow, isExpired } = require('../utils/otp');

const router = express.Router();

function signToken(user) {
  return jwt.sign({ sub: user.id }, config.jwtSecret, { expiresIn: config.jwtExpiresIn });
}

function publicUser(user) {
  const { password_hash, ...safe } = user;
  return safe;
}

/** Sends (or in demo mode, just logs + echoes back) a one-time code. */
function issueOtp(userId, purpose) {
  const code = generateOtp();
  db.prepare('INSERT INTO otp_codes (user_id, code, purpose, expires_at) VALUES (?, ?, ?, ?)').run(
    userId,
    code,
    purpose,
    minutesFromNow(config.otpExpiryMinutes)
  );
  console.log(`[RYDO demo OTP] user #${userId} (${purpose}) code: ${code}`);
  return code;
}

// POST /api/auth/register
router.post(
  '/register',
  asyncHandler(async (req, res) => {
    const { name, email, phone, password } = req.body;
    const missing = firstMissing(req.body, ['name', 'email', 'phone', 'password']);
    if (missing) return res.status(400).json({ error: missing });
    if (!isEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
    if (!isPhone(phone)) return res.status(400).json({ error: 'Enter a valid phone number.' });
    if (!isStrongEnoughPassword(password)) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const clash = db.prepare('SELECT id FROM users WHERE email = ? OR phone = ?').get(email, phone);
    if (clash) return res.status(409).json({ error: 'An account with that email or phone already exists.' });

    const hash = await bcrypt.hash(password, 10);
    const info = db
      .prepare('INSERT INTO users (name, email, phone, password_hash) VALUES (?, ?, ?, ?)')
      .run(name.trim(), email.trim().toLowerCase(), phone.trim(), hash);

    const demoOtp = issueOtp(info.lastInsertRowid, 'signup');
    res.status(201).json({
      message: 'Account created. Enter the verification code to activate it.',
      userId: info.lastInsertRowid,
      demoOtp: config.demoCommsMode ? demoOtp : undefined,
    });
  })
);

// POST /api/auth/verify-otp { userId, code }
router.post(
  '/verify-otp',
  asyncHandler(async (req, res) => {
    const { userId, code } = req.body;
    const missing = firstMissing(req.body, ['userId', 'code']);
    if (missing) return res.status(400).json({ error: missing });

    const row = db
      .prepare(
        `SELECT * FROM otp_codes WHERE user_id = ? AND purpose = 'signup' AND consumed = 0
         ORDER BY id DESC LIMIT 1`
      )
      .get(userId);
    if (!row || row.code !== String(code)) return res.status(400).json({ error: 'Incorrect verification code.' });
    if (isExpired(row.expires_at)) return res.status(400).json({ error: 'That code has expired. Request a new one.' });

    db.prepare('UPDATE otp_codes SET consumed = 1 WHERE id = ?').run(row.id);
    db.prepare('UPDATE users SET phone_verified = 1 WHERE id = ?').run(userId);

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    res.json({ token: signToken(user), user: publicUser(user) });
  })
);

// POST /api/auth/resend-otp { userId }
router.post(
  '/resend-otp',
  asyncHandler(async (req, res) => {
    const { userId } = req.body;
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user) return res.status(404).json({ error: 'Account not found.' });
    const demoOtp = issueOtp(userId, 'signup');
    res.json({ message: 'A new code has been sent.', demoOtp: config.demoCommsMode ? demoOtp : undefined });
  })
);

// POST /api/auth/login { email, password }
router.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { email, password } = req.body;
    const missing = firstMissing(req.body, ['email', 'password']);
    if (missing) return res.status(400).json({ error: missing });

    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).trim().toLowerCase());
    if (!user) return res.status(401).json({ error: 'Incorrect email or password.' });

    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) return res.status(401).json({ error: 'Incorrect email or password.' });
    if (user.status === 'suspended') return res.status(403).json({ error: 'This account has been suspended.' });

    if (!user.phone_verified) {
      const demoOtp = issueOtp(user.id, 'signup');
      return res.status(403).json({
        error: 'Verify your account before signing in.',
        needsVerification: true,
        userId: user.id,
        demoOtp: config.demoCommsMode ? demoOtp : undefined,
      });
    }

    res.json({ token: signToken(user), user: publicUser(user) });
  })
);

// POST /api/auth/forgot-password { email }
router.post(
  '/forgot-password',
  asyncHandler(async (req, res) => {
    const { email } = req.body;
    if (!isEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });

    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).trim().toLowerCase());
    // Always respond the same way whether the account exists or not, so the
    // form can't be used to probe which emails are registered.
    if (!user) return res.json({ message: 'If that account exists, a reset code has been sent.' });

    const token = generateToken();
    db.prepare('INSERT INTO otp_codes (user_id, code, purpose, expires_at) VALUES (?, ?, ?, ?)').run(
      user.id,
      token,
      'reset',
      minutesFromNow(config.resetExpiryMinutes)
    );
    console.log(`[RYDO demo reset token] user #${user.id} token: ${token}`);
    res.json({
      message: 'If that account exists, a reset code has been sent.',
      demoResetToken: config.demoCommsMode ? token : undefined,
      demoUserId: config.demoCommsMode ? user.id : undefined,
    });
  })
);

// POST /api/auth/reset-password { userId, token, newPassword }
router.post(
  '/reset-password',
  asyncHandler(async (req, res) => {
    const { userId, token, newPassword } = req.body;
    const missing = firstMissing(req.body, ['userId', 'token', 'newPassword']);
    if (missing) return res.status(400).json({ error: missing });
    if (!isStrongEnoughPassword(newPassword)) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const row = db
      .prepare(
        `SELECT * FROM otp_codes WHERE user_id = ? AND purpose = 'reset' AND consumed = 0
         ORDER BY id DESC LIMIT 1`
      )
      .get(userId);
    if (!row || row.code !== token) return res.status(400).json({ error: 'That reset link is invalid.' });
    if (isExpired(row.expires_at)) return res.status(400).json({ error: 'That reset link has expired.' });

    const hash = await bcrypt.hash(newPassword, 10);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, userId);
    db.prepare('UPDATE otp_codes SET consumed = 1 WHERE id = ?').run(row.id);

    res.json({ message: 'Password updated. You can now sign in.' });
  })
);

// GET /api/auth/me
router.get('/me', requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));

module.exports = router;
