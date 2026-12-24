const db = require('../db');
const config = require('../config');
const { round2 } = require('./fare');

async function settleRide(ride) {
  const fare = Number(ride.final_fare);
  const commission = round2(fare * (config.platformCommissionPercent / 100));
  const driverNet = round2(fare - commission);

  if (ride.payment_method === 'wallet') {
    const rider = await db.get('SELECT wallet_balance FROM users WHERE id = ?', [ride.rider_id]);
    if (Number(rider.wallet_balance) < fare) {
      const err = new Error('Insufficient wallet balance. Top up or switch to cash to complete this ride.');
      err.status = 402;
      throw err;
    }

    const riderBalanceAfter = round2(Number(rider.wallet_balance) - fare);
    await db.query('UPDATE users SET wallet_balance = ? WHERE id = ?', [riderBalanceAfter, ride.rider_id]);
    await db.query(
      'INSERT INTO wallet_transactions (user_id, type, amount, ride_id, balance_after, note) VALUES (?, ?, ?, ?, ?, ?)',
      [ride.rider_id, 'ride_payment', -fare, ride.id, riderBalanceAfter, `Ride #${ride.id} fare`]
    );

    const driver = await db.get('SELECT wallet_balance FROM users WHERE id = ?', [ride.driver_id]);
    const driverBalanceAfter = round2(Number(driver.wallet_balance) + driverNet);
    await db.query('UPDATE users SET wallet_balance = ? WHERE id = ?', [driverBalanceAfter, ride.driver_id]);
    await db.query(
      'INSERT INTO wallet_transactions (user_id, type, amount, ride_id, balance_after, note) VALUES (?, ?, ?, ?, ?, ?)',
      [ride.driver_id, 'ride_earning', driverNet, ride.id, driverBalanceAfter, `Ride #${ride.id} earning (after ${config.platformCommissionPercent}% commission)`]
    );
  } else {
    const riderRow = await db.get('SELECT wallet_balance FROM users WHERE id = ?', [ride.rider_id]);
    await db.query(
      'INSERT INTO wallet_transactions (user_id, type, amount, ride_id, balance_after, note) VALUES (?, ?, ?, ?, ?, ?)',
      [ride.rider_id, 'ride_payment', -fare, ride.id, Number(riderRow.wallet_balance), `Ride #${ride.id} fare (cash)`]
    );
    const driverRow = await db.get('SELECT wallet_balance FROM users WHERE id = ?', [ride.driver_id]);
    await db.query(
      'INSERT INTO wallet_transactions (user_id, type, amount, ride_id, balance_after, note) VALUES (?, ?, ?, ?, ?, ?)',
      [ride.driver_id, 'ride_earning', driverNet, ride.id, Number(driverRow.wallet_balance), `Ride #${ride.id} earning (cash, after ${config.platformCommissionPercent}% commission)`]
    );
  }

  await db.query("UPDATE rides SET payment_status = 'paid' WHERE id = ?", [ride.id]);
  return { commission, driverNet };
}

module.exports = { settleRide };
