const express = require('express');
const db = require('../db');
const config = require('../config');
const { asyncHandler } = require('../middleware/errorHandler');
const { requireAuth, requireAdmin, requireDriverEnabled } = require('../middleware/auth');
const { round2 } = require('../utils/fare');
const { notifyUser } = require('../sockets');

const router = express.Router();

router.get(
  '/receipt/:rideId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ride = await db.get('SELECT * FROM rides WHERE id = ?', [req.params.rideId]);
    if (!ride) return res.status(404).json({ error: 'Ride not found.' });
    if (![ride.rider_id, ride.driver_id].includes(req.user.id) && !req.user.is_admin) {
      return res.status(403).json({ error: 'You are not part of this ride.' });
    }
    const transactions = await db.all('SELECT * FROM wallet_transactions WHERE ride_id = ?', [ride.id]);
    const commission = ride.final_fare ? round2(Number(ride.final_fare) * (config.platformCommissionPercent / 100)) : null;
    res.json({ ride, transactions, platformCommissionPercent: config.platformCommissionPercent, commission });
  })
);

router.get(
  '/earnings',
  requireAuth,
  requireDriverEnabled,
  asyncHandler(async (req, res) => {
    const rows = await db.all(
      "SELECT * FROM wallet_transactions WHERE user_id = ? AND type = 'ride_earning' ORDER BY id DESC",
      [req.user.id]
    );
    const total = round2(rows.reduce((sum, r) => sum + Number(r.amount), 0));
    const countRow = await db.get(
      "SELECT COUNT(*) AS n FROM rides WHERE driver_id = ? AND status = 'completed'",
      [req.user.id]
    );
    res.json({ total, completedRides: Number(countRow.n), transactions: rows.slice(0, 50) });
  })
);

router.post(
  '/refund/:rideId',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const ride = await db.get('SELECT * FROM rides WHERE id = ?', [req.params.rideId]);
    if (!ride) return res.status(404).json({ error: 'Ride not found.' });
    if (ride.payment_status !== 'paid') return res.status(409).json({ error: 'Only a paid ride can be refunded.' });

    const amount = Number(ride.final_fare);
    if (ride.payment_method === 'wallet') {
      const rider = await db.get('SELECT wallet_balance FROM users WHERE id = ?', [ride.rider_id]);
      const balanceAfter = round2(Number(rider.wallet_balance) + amount);
      await db.query('UPDATE users SET wallet_balance = ? WHERE id = ?', [balanceAfter, ride.rider_id]);
      await db.query(
        'INSERT INTO wallet_transactions (user_id, type, amount, ride_id, balance_after, note) VALUES (?, ?, ?, ?, ?, ?)',
        [ride.rider_id, 'refund', amount, ride.id, balanceAfter, `Admin refund for ride #${ride.id}`]
      );
    } else {
      const riderRow = await db.get('SELECT wallet_balance FROM users WHERE id = ?', [ride.rider_id]);
      await db.query(
        'INSERT INTO wallet_transactions (user_id, type, amount, ride_id, balance_after, note) VALUES (?, ?, ?, ?, ?, ?)',
        [ride.rider_id, 'refund', amount, ride.id, Number(riderRow.wallet_balance), `Admin refund for ride #${ride.id} (cash, settled outside the app)`]
      );
    }

    await db.query("UPDATE rides SET payment_status = 'refunded' WHERE id = ?", [ride.id]);
    await notifyUser(ride.rider_id, { type: 'refund', title: 'Refund issued', body: `PKR ${amount} was refunded for ride #${ride.id}.`, data: { rideId: ride.id } });
    res.json({ message: 'Refund recorded.' });
  })
);

module.exports = router;
