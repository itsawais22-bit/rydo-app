const express = require('express');
const db = require('../db');
const config = require('../config');
const { asyncHandler } = require('../middleware/errorHandler');
const { requireAuth } = require('../middleware/auth');
const { uploadAvatar } = require('../middleware/upload');
const { isPhone } = require('../utils/validators');
const { round2 } = require('../utils/fare');

const router = express.Router();

function publicUser(user) {
  const { password_hash, ...safe } = user;
  return safe;
}

// PATCH /api/users/me — update name / phone
router.patch(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { name, phone } = req.body;
    if (phone && !isPhone(phone)) return res.status(400).json({ error: 'Enter a valid phone number.' });

    db.prepare('UPDATE users SET name = COALESCE(?, name), phone = COALESCE(?, phone), updated_at = datetime(\'now\') WHERE id = ?')
      .run(name || null, phone || null, req.user.id);

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    res.json({ user: publicUser(user) });
  })
);

// POST /api/users/me/avatar
router.post('/me/avatar', requireAuth, uploadAvatar.single('avatar'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file received.' });
  const relPath = `/uploads/avatars/${req.file.filename}`;
  db.prepare('UPDATE users SET avatar_path = ? WHERE id = ?').run(relPath, req.user.id);
  res.json({ avatarPath: relPath });
});

// POST /api/users/me/mode { mode: 'rider' | 'driver' }
router.post('/me/mode', requireAuth, (req, res) => {
  const { mode } = req.body;
  if (!['rider', 'driver'].includes(mode)) return res.status(400).json({ error: 'Mode must be rider or driver.' });
  if (mode === 'driver' && !req.user.is_driver_enabled) {
    return res.status(403).json({ error: 'Apply for Driver Mode and get approved first.' });
  }
  db.prepare('UPDATE users SET active_mode = ? WHERE id = ?').run(mode, req.user.id);
  res.json({ activeMode: mode });
});

// GET /api/users/me/notifications
router.get('/me/notifications', requireAuth, (req, res) => {
  const rows = db
    .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50')
    .all(req.user.id);
  res.json({ notifications: rows });
});

// POST /api/users/me/notifications/read-all
router.post('/me/notifications/read-all', requireAuth, (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.user.id);
  res.json({ message: 'All notifications marked read.' });
});

// GET /api/users/me/wallet
router.get('/me/wallet', requireAuth, (req, res) => {
  const transactions = db
    .prepare('SELECT * FROM wallet_transactions WHERE user_id = ? ORDER BY id DESC LIMIT 100')
    .all(req.user.id);
  res.json({ balance: req.user.wallet_balance, transactions });
});

// POST /api/users/me/wallet/topup { amount }
// There's no real payment gateway here — this simulates adding funds so the
// in-app wallet payment method has something real to deduct from.
router.post(
  '/me/wallet/topup',
  requireAuth,
  asyncHandler(async (req, res) => {
    const amount = Number(req.body.amount);
    if (!amount || amount <= 0 || amount > 50000) {
      return res.status(400).json({ error: 'Enter an amount between 1 and 50,000.' });
    }
    const newBalance = round2(req.user.wallet_balance + amount);
    db.prepare('UPDATE users SET wallet_balance = ? WHERE id = ?').run(newBalance, req.user.id);
    db.prepare(
      'INSERT INTO wallet_transactions (user_id, type, amount, balance_after, note) VALUES (?, ?, ?, ?, ?)'
    ).run(req.user.id, 'topup', amount, newBalance, 'Wallet top-up (simulated)');
    res.json({ balance: newBalance });
  })
);

module.exports = router;
