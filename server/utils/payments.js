const db = require('../db');
const config = require('../config');
const { round2 } = require('./fare');

/**
 * Settles a completed ride's payment and records it on both ledgers:
 * - wallet_transactions is the source of truth for "Driver Earnings" and
 *   "Transaction History" (every completed ride adds one row here,
 *   cash or wallet).
 * - users.wallet_balance only moves for actual in-app wallet money; a cash
 *   ride is collected by the driver in person, so the balance doesn't change.
 * Throws if the rider chose wallet payment but doesn't have enough balance.
 */
function settleRide(ride) {
  const fare = ride.final_fare;
  const commission = round2(fare * (config.platformCommissionPercent / 100));
  const driverNet = round2(fare - commission);

  if (ride.payment_method === 'wallet') {
    const rider = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(ride.rider_id);
    if (rider.wallet_balance < fare) {
      const err = new Error('Insufficient wallet balance. Top up or switch to cash to complete this ride.');
      err.status = 402;
      throw err;
    }

    const riderBalanceAfter = round2(rider.wallet_balance - fare);
    db.prepare('UPDATE users SET wallet_balance = ? WHERE id = ?').run(riderBalanceAfter, ride.rider_id);
    db.prepare(
      'INSERT INTO wallet_transactions (user_id, type, amount, ride_id, balance_after, note) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(ride.rider_id, 'ride_payment', -fare, ride.id, riderBalanceAfter, `Ride #${ride.id} fare`);

    const driver = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(ride.driver_id);
    const driverBalanceAfter = round2(driver.wallet_balance + driverNet);
    db.prepare('UPDATE users SET wallet_balance = ? WHERE id = ?').run(driverBalanceAfter, ride.driver_id);
    db.prepare(
      'INSERT INTO wallet_transactions (user_id, type, amount, ride_id, balance_after, note) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(ride.driver_id, 'ride_earning', driverNet, ride.id, driverBalanceAfter, `Ride #${ride.id} earning (after ${config.platformCommissionPercent}% commission)`);
  } else {
    // Cash: nothing moves in the wallet, but both sides still get a
    // transaction-history row so earnings/spend reporting stays complete.
    db.prepare(
      'INSERT INTO wallet_transactions (user_id, type, amount, ride_id, balance_after, note) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(ride.rider_id, 'ride_payment', -fare, ride.id, (db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(ride.rider_id)).wallet_balance, `Ride #${ride.id} fare (cash)`);
    const driverBalance = db.prepare('SELECT wallet_balance FROM users WHERE id = ?').get(ride.driver_id).wallet_balance;
    db.prepare(
      'INSERT INTO wallet_transactions (user_id, type, amount, ride_id, balance_after, note) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(ride.driver_id, 'ride_earning', driverNet, ride.id, driverBalance, `Ride #${ride.id} earning (cash, after ${config.platformCommissionPercent}% commission)`);
  }

  db.prepare("UPDATE rides SET payment_status = 'paid' WHERE id = ?").run(ride.id);
  return { commission, driverNet };
}

module.exports = { settleRide };
