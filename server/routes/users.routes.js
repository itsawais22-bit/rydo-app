const express = require('express');
const db = require('../db');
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

router.patch(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { name, phone } = req.body;
    if (phone && !isPhone(phone)) return res.status(400).json({ error: 'Enter a valid phone number.' });

    await db.query(
      "UPDATE users SET name = COALESCE(?, name), phone = COALESCE(?, phone), updated_at = NOW()::text WHERE id = ?",
      [name || null, phone || null, req.user.id]
    );

    const user = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
    res.json({ user: publicUser(user) });
  })
);

router.post(
  '/me/avatar',
  requireAuth,
  uploadAvatar.single('avatar'),
  asyncHandler(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file received.' });
    const relPath = `/uploads/avatars/${req.file.filename}`;
    await db.query('UPDATE users SET avatar_path = ? WHERE id = ?', [relPath, req.user.id]);
    res.json({ avatarPath: relPath });
  })
);

router.post(
  '/me/mode',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { mode } = req.body;
    if (!['rider', 'driver'].includes(mode)) return res.status(400).json({ error: 'Mode must be rider or driver.' });
    if (mode === 'driver' && !req.user.is_driver_enabled) {
      return res.status(403).json({ error: 'Apply for Driver Mode and get approved first.' });
    }
    await db.query('UPDATE users SET active_mode = ? WHERE id = ?', [mode, req.user.id]);
    res.json({ activeMode: mode });
  })
);

router.get(
  '/me/notifications',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rows = await db.all('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50', [req.user.id]);
    res.json({ notifications: rows });
  })
);

router.post(
  '/me/notifications/read-all',
  requireAuth,
  asyncHandler(async (req, res) => {
    await db.query('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [req.user.id]);
    res.json({ message: 'All notifications marked read.' });
  })
);

router.get(
  '/me/wallet',
  requireAuth,
  asyncHandler(async (req, res) => {
    const transactions = await db.all(
      'SELECT * FROM wallet_transactions WHERE user_id = ? ORDER BY id DESC LIMIT 100',
      [req.user.id]
    );
    res.json({ balance: Number(req.user.wallet_balance), transactions });
  })
);

router.post(
  '/me/wallet/topup',
  requireAuth,
  asyncHandler(async (req, res) => {
    const amount = Number(req.body.amount);
    if (!amount || amount <= 0 || amount > 50000) {
      return res.status(400).json({ error: 'Enter an amount between 1 and 50,000.' });
    }
    const newBalance = round2(Number(req.user.wallet_balance) + amount);
    await db.query('UPDATE users SET wallet_balance = ? WHERE id = ?', [newBalance, req.user.id]);
    await db.query(
      'INSERT INTO wallet_transactions (user_id, type, amount, balance_after, note) VALUES (?, ?, ?, ?, ?)',
      [req.user.id, 'topup', amount, newBalance, 'Wallet top-up (simulated)']
    );
    res.json({ balance: newBalance });
  })
);

module.exports = router;
