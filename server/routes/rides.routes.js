const express = require('express');
const db = require('../db');
const config = require('../config');
const { asyncHandler } = require('../middleware/errorHandler');
const { requireAuth, requireDriverEnabled } = require('../middleware/auth');
const { firstMissing } = require('../utils/validators');
const { distanceKm, roadDistanceKm, estimateDurationMin } = require('../utils/geo');
const { calculateFare, getTrafficLevel } = require('../utils/fare');
const { generateOtp } = require('../utils/otp');
const { tryMatchCarpool } = require('../utils/carpool');
const { settleRide } = require('../utils/payments');
const { notifyUser, emitToUser } = require('../sockets');

const router = express.Router();

async function computeTrip({ pickup, drop, vehicleType, trafficLevel }) {
  const straight = distanceKm(pickup, drop);
  const distKm = roadDistanceKm(straight);
  const traffic = await getTrafficLevel(trafficLevel);
  const durationMin = estimateDurationMin(distKm, vehicleType, Number(traffic.multiplier));
  const fare = await calculateFare({ distanceKm: distKm, durationMin, vehicleType, trafficLevel: traffic.level });
  return { distKm, durationMin, fare };
}

async function getRideOrFail(id) {
  const ride = await db.get('SELECT * FROM rides WHERE id = ?', [id]);
  if (!ride) {
    const err = new Error('Ride not found.');
    err.status = 404;
    throw err;
  }
  return ride;
}

function assertParty(ride, userId, isAdmin) {
  if (isAdmin) return;
  if (ride.rider_id !== userId && ride.driver_id !== userId) {
    const err = new Error('You are not part of this ride.');
    err.status = 403;
    throw err;
  }
}

async function logEvent(rideId, eventType, extra = {}) {
  await db.query('INSERT INTO ride_events (ride_id, event_type, lat, lng, meta) VALUES (?, ?, ?, ?, ?)', [
    rideId,
    eventType,
    extra.lat ?? null,
    extra.lng ?? null,
    extra.meta ? JSON.stringify(extra.meta) : null,
  ]);
}

router.get(
  '/fare-config',
  asyncHandler(async (req, res) => {
    res.json({ fareConfig: await db.all('SELECT * FROM fare_config') });
  })
);

router.post(
  '/estimate',
  asyncHandler(async (req, res) => {
    const { pickup, drop, vehicleType, trafficLevel } = req.body;
    const missing = firstMissing(req.body, ['pickup', 'drop', 'vehicleType']);
    if (missing) return res.status(400).json({ error: missing });
    if (!['bike', 'rickshaw', 'car'].includes(vehicleType)) {
      return res.status(400).json({ error: 'Vehicle type must be bike, rickshaw, or car.' });
    }
    const { distKm, durationMin, fare } = await computeTrip({ pickup, drop, vehicleType, trafficLevel });
    res.json({ distanceKm: Math.round(distKm * 10) / 10, durationMin, fare });
  })
);

router.post(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { pickup, drop, vehicleType, proposedFare, paymentMethod, trafficLevel, carpoolEnabled } = req.body;
    const missing = firstMissing(req.body, ['pickup', 'drop', 'vehicleType']);
    if (missing) return res.status(400).json({ error: missing });
    if (!['bike', 'rickshaw', 'car'].includes(vehicleType)) {
      return res.status(400).json({ error: 'Vehicle type must be bike, rickshaw, or car.' });
    }
    if (carpoolEnabled && vehicleType !== 'car') {
      return res.status(400).json({ error: 'Carpooling is only available for car rides.' });
    }

    const activeExisting = await db.get(
      "SELECT id FROM rides WHERE rider_id = ? AND status NOT IN ('completed','cancelled')",
      [req.user.id]
    );
    if (activeExisting) return res.status(409).json({ error: 'Finish or cancel your current ride before booking another.' });

    const { distKm, durationMin, fare } = await computeTrip({ pickup, drop, vehicleType, trafficLevel });

    const info = await db.run(
      `INSERT INTO rides
         (rider_id, vehicle_type, pickup_label, pickup_lat, pickup_lng, drop_label, drop_lat, drop_lng,
          distance_km, est_duration_min, traffic_level, fare_estimate, rider_proposed_fare,
          payment_method, carpool_enabled, start_otp)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      [
        req.user.id,
        vehicleType,
        pickup.label || 'Pickup location',
        pickup.lat,
        pickup.lng,
        drop.label || 'Destination',
        drop.lat,
        drop.lng,
        distKm,
        durationMin,
        fare.trafficLevel,
        fare.total,
        proposedFare || fare.total,
        paymentMethod === 'wallet' ? 'wallet' : 'cash',
        carpoolEnabled ? 1 : 0,
        generateOtp(),
      ]
    );

    const ride = await getRideOrFail(info.lastInsertRowid);
    await logEvent(ride.id, 'requested', { lat: pickup.lat, lng: pickup.lng });

    const carpoolGroupId = await tryMatchCarpool(ride);
    if (carpoolGroupId) {
      await logEvent(ride.id, 'carpool_matched', { meta: { carpoolGroupId } });
      const partners = await db.all('SELECT rider_id FROM rides WHERE carpool_group_id = ? AND id != ?', [carpoolGroupId, ride.id]);
      for (const p of partners) {
        await notifyUser(p.rider_id, {
          type: 'carpool_matched',
          title: 'Carpool match found',
          body: 'Another rider on your route joined your trip — fares just got cheaper for both of you.',
        });
      }
    }

    const finalRide = await getRideOrFail(ride.id);
    res.status(201).json({ ride: finalRide });
  })
);

router.get(
  '/active',
  requireAuth,
  asyncHandler(async (req, res) => {
    const as = req.query.as === 'driver' ? 'driver_id' : 'rider_id';
    const ride = await db.get(
      `SELECT * FROM rides WHERE ${as} = ? AND status NOT IN ('completed','cancelled') ORDER BY id DESC LIMIT 1`,
      [req.user.id]
    );
    res.json({ ride: ride || null });
  })
);

router.get(
  '/mine',
  requireAuth,
  asyncHandler(async (req, res) => {
    const as = req.query.as === 'driver' ? 'driver_id' : 'rider_id';
    const rows = await db.all(`SELECT * FROM rides WHERE ${as} = ? ORDER BY id DESC LIMIT 100`, [req.user.id]);
    res.json({ rides: rows });
  })
);

router.get(
  '/requests/incoming',
  requireAuth,
  requireDriverEnabled,
  asyncHandler(async (req, res) => {
    const myStatus = await db.get('SELECT * FROM driver_status WHERE user_id = ?', [req.user.id]);
    if (!myStatus?.is_online) return res.json({ requests: [] });

    const rows = await db.all(
      `SELECT r.* FROM rides r
       WHERE r.status IN ('requested','negotiating') AND r.vehicle_type = ? AND r.rider_id != ?
         AND r.id NOT IN (SELECT ride_id FROM ride_offers WHERE driver_id = ? AND status != 'withdrawn')
       ORDER BY r.id DESC LIMIT 25`,
      [myStatus.vehicle_type, req.user.id, req.user.id]
    );

    const withDistance = rows
      .map((r) => ({
        ...r,
        pickupDistanceKm: Math.round(distanceKm({ lat: Number(myStatus.lat), lng: Number(myStatus.lng) }, { lat: Number(r.pickup_lat), lng: Number(r.pickup_lng) }) * 10) / 10,
      }))
      .filter((r) => r.pickupDistanceKm <= config.driverSearchRadiusKm)
      .sort((a, b) => a.pickupDistanceKm - b.pickupDistanceKm);

    res.json({ requests: withDistance });
  })
);

router.get(
  '/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ride = await getRideOrFail(req.params.id);
    assertParty(ride, req.user.id, req.user.is_admin);
    const offers = await db.all(
      `SELECT ro.*, u.name AS driver_name, u.rating_avg, u.rating_count, u.avatar_path
       FROM ride_offers ro JOIN users u ON u.id = ro.driver_id
       WHERE ro.ride_id = ? ORDER BY ro.id DESC`,
      [ride.id]
    );
    const events = await db.all('SELECT * FROM ride_events WHERE ride_id = ? ORDER BY id ASC', [ride.id]);
    const driver = ride.driver_id ? await db.get('SELECT id, name, phone, avatar_path, rating_avg, rating_count FROM users WHERE id = ?', [ride.driver_id]) : null;
    const rider = await db.get('SELECT id, name, phone, avatar_path, rating_avg, rating_count FROM users WHERE id = ?', [ride.rider_id]);
    res.json({ ride, offers, events, driver, rider });
  })
);

router.post(
  '/:id/offers',
  requireAuth,
  requireDriverEnabled,
  asyncHandler(async (req, res) => {
    const ride = await getRideOrFail(req.params.id);
    if (ride.rider_id === req.user.id) return res.status(400).json({ error: "You can't accept your own ride request." });
    if (!['requested', 'negotiating'].includes(ride.status)) {
      return res.status(409).json({ error: 'This ride is no longer open for offers.' });
    }
    const amount = Number(req.body.amount);
    if (!amount || amount <= 0) return res.status(400).json({ error: 'Enter a valid offer amount.' });

    await db.query(
      'INSERT INTO ride_offers (ride_id, driver_id, amount, proposed_by, eta_min) VALUES (?, ?, ?, ?, ?)',
      [ride.id, req.user.id, amount, 'driver', req.body.etaMin || null]
    );

    if (ride.status === 'requested') await db.query("UPDATE rides SET status = 'negotiating' WHERE id = ?", [ride.id]);

    await notifyUser(ride.rider_id, {
      type: 'new_offer',
      title: 'New driver offer',
      body: `${req.user.name} offered PKR ${amount} for your ride.`,
      data: { rideId: ride.id },
    });
    res.status(201).json({ message: 'Offer sent.' });
  })
);

router.get(
  '/:id/offers',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ride = await getRideOrFail(req.params.id);
    assertParty(ride, req.user.id, req.user.is_admin);
    const offers = await db.all(
      `SELECT ro.*, u.name AS driver_name, u.rating_avg, u.rating_count, u.avatar_path
       FROM ride_offers ro JOIN users u ON u.id = ro.driver_id
       WHERE ro.ride_id = ? ORDER BY ro.id DESC`,
      [ride.id]
    );
    res.json({ offers });
  })
);

router.post(
  '/:id/counter',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ride = await getRideOrFail(req.params.id);
    if (ride.rider_id !== req.user.id) return res.status(403).json({ error: 'Only the rider can counter-offer.' });
    const { driverId, amount } = req.body;
    const missing = firstMissing(req.body, ['driverId', 'amount']);
    if (missing) return res.status(400).json({ error: missing });

    await db.query('INSERT INTO ride_offers (ride_id, driver_id, amount, proposed_by) VALUES (?, ?, ?, ?)', [
      ride.id,
      driverId,
      amount,
      'rider',
    ]);

    await notifyUser(driverId, {
      type: 'rider_counter',
      title: 'Rider countered your offer',
      body: `New counter-offer: PKR ${amount}.`,
      data: { rideId: ride.id },
    });
    res.status(201).json({ message: 'Counter-offer sent.' });
  })
);

router.post(
  '/:id/accept-offer',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ride = await getRideOrFail(req.params.id);
    if (ride.rider_id !== req.user.id) return res.status(403).json({ error: 'Only the rider can accept an offer.' });
    if (!['requested', 'negotiating'].includes(ride.status)) {
      return res.status(409).json({ error: 'This ride has already moved past negotiation.' });
    }
    const offer = await db.get('SELECT * FROM ride_offers WHERE id = ? AND ride_id = ?', [req.body.offerId, ride.id]);
    if (!offer || offer.status !== 'pending') return res.status(400).json({ error: 'That offer is no longer available.' });

    await db.query(
      "UPDATE rides SET driver_id = ?, final_fare = ?, status = 'accepted', accepted_at = NOW()::text WHERE id = ?",
      [offer.driver_id, offer.amount, ride.id]
    );
    await db.query("UPDATE ride_offers SET status = 'accepted' WHERE id = ?", [offer.id]);
    await db.query("UPDATE ride_offers SET status = 'rejected' WHERE ride_id = ? AND id != ? AND status = 'pending'", [ride.id, offer.id]);
    await logEvent(ride.id, 'accepted', { meta: { driverId: offer.driver_id, fare: offer.amount } });

    const rejected = await db.all("SELECT DISTINCT driver_id FROM ride_offers WHERE ride_id = ? AND status = 'rejected'", [ride.id]);
    rejected.forEach((o) => emitToUser(o.driver_id, 'ride:offer_rejected', { rideId: ride.id }));
    await notifyUser(offer.driver_id, {
      type: 'offer_accepted',
      title: 'Ride confirmed',
      body: `Your offer of PKR ${offer.amount} was accepted. Head to the pickup point.`,
      data: { rideId: ride.id },
    });

    const updated = await getRideOrFail(ride.id);
    res.json({ ride: updated });
  })
);

router.post(
  '/:id/arrived',
  requireAuth,
  requireDriverEnabled,
  asyncHandler(async (req, res) => {
    const ride = await getRideOrFail(req.params.id);
    if (ride.driver_id !== req.user.id) return res.status(403).json({ error: 'Only the assigned driver can do this.' });
    if (ride.status !== 'accepted') return res.status(409).json({ error: 'Ride is not awaiting pickup.' });
    await db.query("UPDATE rides SET status = 'driver_arrived' WHERE id = ?", [ride.id]);
    await logEvent(ride.id, 'driver_arrived');
    await notifyUser(ride.rider_id, { type: 'driver_arrived', title: 'Your driver has arrived', body: 'Share your start code to begin the ride.', data: { rideId: ride.id } });
    res.json({ message: 'Marked as arrived.' });
  })
);

router.post(
  '/:id/start',
  requireAuth,
  requireDriverEnabled,
  asyncHandler(async (req, res) => {
    const ride = await getRideOrFail(req.params.id);
    if (ride.driver_id !== req.user.id) return res.status(403).json({ error: 'Only the assigned driver can do this.' });
    if (!['accepted', 'driver_arrived'].includes(ride.status)) return res.status(409).json({ error: 'Ride cannot be started from its current status.' });
    if (String(req.body.otp) !== ride.start_otp) return res.status(400).json({ error: 'Incorrect start code.' });

    await db.query("UPDATE rides SET status = 'in_progress', started_at = NOW()::text WHERE id = ?", [ride.id]);
    await logEvent(ride.id, 'started');
    await notifyUser(ride.rider_id, { type: 'ride_started', title: 'Ride started', body: 'Enjoy your trip.', data: { rideId: ride.id } });
    res.json({ message: 'Ride started.' });
  })
);

router.post(
  '/:id/complete',
  requireAuth,
  requireDriverEnabled,
  asyncHandler(async (req, res) => {
    const ride = await getRideOrFail(req.params.id);
    if (ride.driver_id !== req.user.id) return res.status(403).json({ error: 'Only the assigned driver can do this.' });
    if (ride.status !== 'in_progress') return res.status(409).json({ error: 'Ride is not in progress.' });

    await settleRide(ride);
    await db.query("UPDATE rides SET status = 'completed', completed_at = NOW()::text WHERE id = ?", [ride.id]);
    await logEvent(ride.id, 'completed');

    const updated = await getRideOrFail(ride.id);
    await notifyUser(ride.rider_id, { type: 'ride_completed', title: 'Ride completed', body: `Total fare: PKR ${updated.final_fare}. Rate your driver.`, data: { rideId: ride.id } });
    res.json({ ride: updated });
  })
);

router.post(
  '/:id/cancel',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ride = await getRideOrFail(req.params.id);
    assertParty(ride, req.user.id, req.user.is_admin);
    if (['completed', 'cancelled'].includes(ride.status)) return res.status(409).json({ error: 'Ride already finished.' });

    await db.query(
      "UPDATE rides SET status = 'cancelled', cancelled_by = ?, cancel_reason = ?, cancelled_at = NOW()::text WHERE id = ?",
      [req.user.id, req.body.reason || null, ride.id]
    );
    await logEvent(ride.id, 'cancelled', { meta: { by: req.user.id, reason: req.body.reason } });

    const other = ride.rider_id === req.user.id ? ride.driver_id : ride.rider_id;
    if (other) await notifyUser(other, { type: 'ride_cancelled', title: 'Ride cancelled', body: req.body.reason || 'The ride was cancelled.', data: { rideId: ride.id } });
    res.json({ message: 'Ride cancelled.' });
  })
);

router.post(
  '/:id/rate',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ride = await getRideOrFail(req.params.id);
    assertParty(ride, req.user.id, req.user.is_admin);
    if (ride.status !== 'completed') return res.status(409).json({ error: 'You can only rate a completed ride.' });

    const stars = Number(req.body.stars);
    if (!stars || stars < 1 || stars > 5) return res.status(400).json({ error: 'Stars must be between 1 and 5.' });
    const rateeId = req.user.id === ride.rider_id ? ride.driver_id : ride.rider_id;

    try {
      await db.query('INSERT INTO ratings (ride_id, rater_id, ratee_id, stars, review) VALUES (?, ?, ?, ?, ?)', [
        ride.id,
        req.user.id,
        rateeId,
        stars,
        req.body.review || null,
      ]);
    } catch {
      return res.status(409).json({ error: 'You already rated this ride.' });
    }

    const agg = await db.get('SELECT AVG(stars) AS avg, COUNT(*) AS n FROM ratings WHERE ratee_id = ?', [rateeId]);
    await db.query('UPDATE users SET rating_avg = ?, rating_count = ? WHERE id = ?', [
      Math.round(Number(agg.avg) * 10) / 10,
      Number(agg.n),
      rateeId,
    ]);
    res.status(201).json({ message: 'Thanks for your feedback.' });
  })
);

module.exports = router;
