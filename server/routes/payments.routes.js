const express = require('express');
const db = require('../db');
const config = require('../config');
const { asyncHandler } = require('../middleware/errorHandler');
const { requireAuth, requireAdmin, requireDriverEnabled } = require('../middleware/auth');
const { round2 } = require('../utils/fare');
const { notifyUser } = require('../sockets');

const router = express.Router();

// GET /api/payments/receipt/:rideId
router.get('/receipt/:rideId', requireAuth, (req, res) => {
  const ride = db.prepare('SELECT * FROM rides WHERE id = ?').get(req.params.rideId);
  if (!ride) return res.status(404).json({ error: 'Ride not found.' });
  if (![ride.rider_id, ride.driver_id].includes(req.user.id) && !req.user.is_admin) {
    return res.status(403).json({ error: 'You are not part of this ride.' });
  }
  const transactions = db.prepare('SELECT * FROM wallet_transactions WHERE ride_id = ?').all(ride.id);
  const commission = ride.final_fare ? round2(ride.final_fare * (config.platformCommissionPercent / 100)) : null;
  res.json({ ride, transactions, platformCommissionPercent: config.platformCommissionPercent, commission });
});

// GET /api/payments/earnings — driver's lifetime + recent earnings
router.get('/earnings', requireAuth, requireDriverEnabled, (req, res) => {
  const rows = db
    .prepare("SELECT * FROM wallet_transactions WHERE user_id = ? AND type = 'ride_earning' ORDER BY id DESC")
    .all(req.user.id);
  const total = round2(rows.reduce((sum, r) => sum + r.amount, 0));
  const completedRides = db
    .prepare("SELECT COUNT(*) AS n FROM rides WHERE driver_id = ? AND status = 'completed'")
    .get(req.user.id).n;
  res.json({ total, completedRides, transactions: rows.slice(0, 50) });
});

// POST /api/payments/refund/:rideId — admin-only refund management
router.post(
  '/refund/:rideId',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const ride = db.prepare('SELECT * FROM rides WHERE id = ?').get(req.params.rideId);
    if (!ride) return res.status(404).json({ error: 'Ride not found.' });
    if (ride.payment_status !== 'paid') return res.status(409).json({ error: 'Only a paid ride can be refunded.' });

    const amount = ride.final_fare;
    if (ride.payment_method === 'wallet') {
      const rider = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(ride.rider_id);
      const balanceAfter = round2(rider.wallet_balance + amount);
      db.prepare('UPDATE users SET wallet_balance = ? WHERE id = ?').run(balanceAfter, ride.rider_id);
      db.prepare(
        'INSERT INTO wallet_transactions (user_id, type, amount, ride_id, balance_after, note) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(ride.rider_id, 'refund', amount, ride.id, balanceAfter, `Admin refund for ride #${ride.id}`);
    } else {
      // Cash refunds happen outside the app; we still log it for the audit trail.
      const riderBalance = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(ride.rider_id).wallet_balance;
      db.prepare(
        'INSERT INTO wallet_transactions (user_id, type, amount, ride_id, balance_after, note) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(ride.rider_id, 'refund', amount, ride.id, riderBalance, `Admin refund for ride #${ride.id} (cash, settled outside the app)`);
    }

    db.prepare("UPDATE rides SET payment_status = 'refunded' WHERE id = ?").run(ride.id);
    notifyUser(ride.rider_id, { type: 'refund', title: 'Refund issued', body: `PKR ${amount} was refunded for ride #${ride.id}.`, data: { rideId: ride.id } });
    res.json({ message: 'Refund recorded.' });
  })
);

module.exports = router;
