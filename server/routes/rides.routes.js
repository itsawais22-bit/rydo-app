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

function computeTrip({ pickup, drop, vehicleType, trafficLevel }) {
  const straight = distanceKm(pickup, drop);
  const distKm = roadDistanceKm(straight);
  const traffic = getTrafficLevel(trafficLevel);
  const durationMin = estimateDurationMin(distKm, vehicleType, traffic.multiplier);
  const fare = calculateFare({ distanceKm: distKm, durationMin, vehicleType, trafficLevel: traffic.level });
  return { distKm, durationMin, fare };
}

function getRideOrFail(id) {
  const ride = db.prepare('SELECT * FROM rides WHERE id = ?').get(id);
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

function logEvent(rideId, eventType, extra = {}) {
  db.prepare('INSERT INTO ride_events (ride_id, event_type, lat, lng, meta) VALUES (?, ?, ?, ?, ?)').run(
    rideId,
    eventType,
    extra.lat ?? null,
    extra.lng ?? null,
    extra.meta ? JSON.stringify(extra.meta) : null
  );
}

// GET /api/rides/fare-config — public, read-only rates for the landing page's
// "fares you can see the math on" table. Admin edits live under /api/admin.
router.get('/fare-config', (req, res) => {
  res.json({ fareConfig: db.prepare('SELECT * FROM fare_config').all() });
});

// POST /api/rides/estimate — public so the landing-page fare demo can call
// the real calculator, not a hardcoded number.
router.post(
  '/estimate',
  asyncHandler(async (req, res) => {
    const { pickup, drop, vehicleType, trafficLevel } = req.body;
    const missing = firstMissing(req.body, ['pickup', 'drop', 'vehicleType']);
    if (missing) return res.status(400).json({ error: missing });
    if (!['bike', 'rickshaw', 'car'].includes(vehicleType)) {
      return res.status(400).json({ error: 'Vehicle type must be bike, rickshaw, or car.' });
    }
    const { distKm, durationMin, fare } = computeTrip({ pickup, drop, vehicleType, trafficLevel });
    res.json({ distanceKm: Math.round(distKm * 10) / 10, durationMin, fare });
  })
);

// POST /api/rides — Book a Ride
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

    const activeExisting = db
      .prepare("SELECT id FROM rides WHERE rider_id = ? AND status NOT IN ('completed','cancelled')")
      .get(req.user.id);
    if (activeExisting) return res.status(409).json({ error: 'Finish or cancel your current ride before booking another.' });

    const { distKm, durationMin, fare } = computeTrip({ pickup, drop, vehicleType, trafficLevel });

    const info = db
      .prepare(
        `INSERT INTO rides
           (rider_id, vehicle_type, pickup_label, pickup_lat, pickup_lng, drop_label, drop_lat, drop_lng,
            distance_km, est_duration_min, traffic_level, fare_estimate, rider_proposed_fare,
            payment_method, carpool_enabled, start_otp)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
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
        generateOtp()
      );

    const ride = getRideOrFail(info.lastInsertRowid);
    logEvent(ride.id, 'requested', { lat: pickup.lat, lng: pickup.lng });

    const carpoolGroupId = tryMatchCarpool(ride);
    if (carpoolGroupId) {
      logEvent(ride.id, 'carpool_matched', { meta: { carpoolGroupId } });
      const partners = db
        .prepare('SELECT rider_id FROM rides WHERE carpool_group_id = ? AND id != ?')
        .all(carpoolGroupId, ride.id);
      partners.forEach((p) =>
        notifyUser(p.rider_id, {
          type: 'carpool_matched',
          title: 'Carpool match found',
          body: 'Another rider on your route joined your trip — fares just got cheaper for both of you.',
        })
      );
    }

    const finalRide = getRideOrFail(ride.id);
    res.status(201).json({ ride: finalRide });
  })
);

// GET /api/rides/active?as=rider|driver
router.get('/active', requireAuth, (req, res) => {
  const as = req.query.as === 'driver' ? 'driver_id' : 'rider_id';
  const ride = db
    .prepare(`SELECT * FROM rides WHERE ${as} = ? AND status NOT IN ('completed','cancelled') ORDER BY id DESC LIMIT 1`)
    .get(req.user.id);
  res.json({ ride: ride || null });
});

// GET /api/rides/mine?as=rider|driver
router.get('/mine', requireAuth, (req, res) => {
  const as = req.query.as === 'driver' ? 'driver_id' : 'rider_id';
  const rows = db.prepare(`SELECT * FROM rides WHERE ${as} = ? ORDER BY id DESC LIMIT 100`).all(req.user.id);
  res.json({ rides: rows });
});

// GET /api/rides/requests/incoming — driver's pending request feed
router.get('/requests/incoming', requireAuth, requireDriverEnabled, (req, res) => {
  const myStatus = db.prepare('SELECT * FROM driver_status WHERE user_id = ?').get(req.user.id);
  if (!myStatus?.is_online) return res.json({ requests: [] });

  const rows = db
    .prepare(
      `SELECT r.* FROM rides r
       WHERE r.status IN ('requested','negotiating') AND r.vehicle_type = ? AND r.rider_id != ?
         AND r.id NOT IN (SELECT ride_id FROM ride_offers WHERE driver_id = ? AND status != 'withdrawn')
       ORDER BY r.id DESC LIMIT 25`
    )
    .all(myStatus.vehicle_type, req.user.id, req.user.id);

  const withDistance = rows
    .map((r) => ({
      ...r,
      pickupDistanceKm: Math.round(distanceKm({ lat: myStatus.lat, lng: myStatus.lng }, { lat: r.pickup_lat, lng: r.pickup_lng }) * 10) / 10,
    }))
    .filter((r) => r.pickupDistanceKm <= config.driverSearchRadiusKm)
    .sort((a, b) => a.pickupDistanceKm - b.pickupDistanceKm);

  res.json({ requests: withDistance });
});

// GET /api/rides/:id
router.get('/:id', requireAuth, (req, res) => {
  const ride = getRideOrFail(req.params.id);
  assertParty(ride, req.user.id, req.user.is_admin);
  const offers = db
    .prepare(
      `SELECT ro.*, u.name AS driver_name, u.rating_avg, u.rating_count, u.avatar_path
       FROM ride_offers ro JOIN users u ON u.id = ro.driver_id
       WHERE ro.ride_id = ? ORDER BY ro.id DESC`
    )
    .all(ride.id);
  const events = db.prepare('SELECT * FROM ride_events WHERE ride_id = ? ORDER BY id ASC').all(ride.id);
  const driver = ride.driver_id ? db.prepare('SELECT id, name, phone, avatar_path, rating_avg, rating_count FROM users WHERE id = ?').get(ride.driver_id) : null;
  const rider = db.prepare('SELECT id, name, phone, avatar_path, rating_avg, rating_count FROM users WHERE id = ?').get(ride.rider_id);
  res.json({ ride, offers, events, driver, rider });
});

// POST /api/rides/:id/offers — driver proposes/accepts the rider's asking fare
router.post(
  '/:id/offers',
  requireAuth,
  requireDriverEnabled,
  asyncHandler(async (req, res) => {
    const ride = getRideOrFail(req.params.id);
    if (ride.rider_id === req.user.id) return res.status(400).json({ error: "You can't accept your own ride request." });
    if (!['requested', 'negotiating'].includes(ride.status)) {
      return res.status(409).json({ error: 'This ride is no longer open for offers.' });
    }
    const amount = Number(req.body.amount);
    if (!amount || amount <= 0) return res.status(400).json({ error: 'Enter a valid offer amount.' });

    db.prepare(
      'INSERT INTO ride_offers (ride_id, driver_id, amount, proposed_by, eta_min) VALUES (?, ?, ?, ?, ?)'
    ).run(ride.id, req.user.id, amount, 'driver', req.body.etaMin || null);

    if (ride.status === 'requested') db.prepare("UPDATE rides SET status = 'negotiating' WHERE id = ?").run(ride.id);

    notifyUser(ride.rider_id, {
      type: 'new_offer',
      title: 'New driver offer',
      body: `${req.user.name} offered PKR ${amount} for your ride.`,
      data: { rideId: ride.id },
    });
    res.status(201).json({ message: 'Offer sent.' });
  })
);

// GET /api/rides/:id/offers
router.get('/:id/offers', requireAuth, (req, res) => {
  const ride = getRideOrFail(req.params.id);
  assertParty(ride, req.user.id, req.user.is_admin);
  const offers = db
    .prepare(
      `SELECT ro.*, u.name AS driver_name, u.rating_avg, u.rating_count, u.avatar_path
       FROM ride_offers ro JOIN users u ON u.id = ro.driver_id
       WHERE ro.ride_id = ? ORDER BY ro.id DESC`
    )
    .all(ride.id);
  res.json({ offers });
});

// POST /api/rides/:id/counter — rider counters one driver's offer
router.post(
  '/:id/counter',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ride = getRideOrFail(req.params.id);
    if (ride.rider_id !== req.user.id) return res.status(403).json({ error: 'Only the rider can counter-offer.' });
    const { driverId, amount } = req.body;
    const missing = firstMissing(req.body, ['driverId', 'amount']);
    if (missing) return res.status(400).json({ error: missing });

    db.prepare(
      'INSERT INTO ride_offers (ride_id, driver_id, amount, proposed_by) VALUES (?, ?, ?, ?)'
    ).run(ride.id, driverId, amount, 'rider');

    notifyUser(driverId, {
      type: 'rider_counter',
      title: 'Rider countered your offer',
      body: `New counter-offer: PKR ${amount}.`,
      data: { rideId: ride.id },
    });
    res.status(201).json({ message: 'Counter-offer sent.' });
  })
);

// POST /api/rides/:id/accept-offer — rider finalizes a driver + fare
router.post(
  '/:id/accept-offer',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ride = getRideOrFail(req.params.id);
    if (ride.rider_id !== req.user.id) return res.status(403).json({ error: 'Only the rider can accept an offer.' });
    if (!['requested', 'negotiating'].includes(ride.status)) {
      return res.status(409).json({ error: 'This ride has already moved past negotiation.' });
    }
    const offer = db.prepare('SELECT * FROM ride_offers WHERE id = ? AND ride_id = ?').get(req.body.offerId, ride.id);
    if (!offer || offer.status !== 'pending') return res.status(400).json({ error: 'That offer is no longer available.' });

    db.prepare(
      "UPDATE rides SET driver_id = ?, final_fare = ?, status = 'accepted', accepted_at = datetime('now') WHERE id = ?"
    ).run(offer.driver_id, offer.amount, ride.id);
    db.prepare("UPDATE ride_offers SET status = 'accepted' WHERE id = ?").run(offer.id);
    db.prepare("UPDATE ride_offers SET status = 'rejected' WHERE ride_id = ? AND id != ? AND status = 'pending'").run(ride.id, offer.id);
    logEvent(ride.id, 'accepted', { meta: { driverId: offer.driver_id, fare: offer.amount } });

    const rejected = db.prepare("SELECT DISTINCT driver_id FROM ride_offers WHERE ride_id = ? AND status = 'rejected'").all(ride.id);
    rejected.forEach((o) =>
      emitToUser(o.driver_id, 'ride:offer_rejected', { rideId: ride.id })
    );
    notifyUser(offer.driver_id, {
      type: 'offer_accepted',
      title: 'Ride confirmed!',
      body: `Your offer of PKR ${offer.amount} was accepted. Head to the pickup point.`,
      data: { rideId: ride.id },
    });

    const updated = getRideOrFail(ride.id);
    res.json({ ride: updated });
  })
);

// POST /api/rides/:id/arrived
router.post('/:id/arrived', requireAuth, requireDriverEnabled, (req, res) => {
  const ride = getRideOrFail(req.params.id);
  if (ride.driver_id !== req.user.id) return res.status(403).json({ error: 'Only the assigned driver can do this.' });
  if (ride.status !== 'accepted') return res.status(409).json({ error: 'Ride is not awaiting pickup.' });
  db.prepare("UPDATE rides SET status = 'driver_arrived' WHERE id = ?").run(ride.id);
  logEvent(ride.id, 'driver_arrived');
  notifyUser(ride.rider_id, { type: 'driver_arrived', title: 'Your driver has arrived', body: 'Share your start code to begin the ride.', data: { rideId: ride.id } });
  res.json({ message: 'Marked as arrived.' });
});

// POST /api/rides/:id/start { otp }
router.post(
  '/:id/start',
  requireAuth,
  requireDriverEnabled,
  asyncHandler(async (req, res) => {
    const ride = getRideOrFail(req.params.id);
    if (ride.driver_id !== req.user.id) return res.status(403).json({ error: 'Only the assigned driver can do this.' });
    if (!['accepted', 'driver_arrived'].includes(ride.status)) return res.status(409).json({ error: 'Ride cannot be started from its current status.' });
    if (String(req.body.otp) !== ride.start_otp) return res.status(400).json({ error: 'Incorrect start code.' });

    db.prepare("UPDATE rides SET status = 'in_progress', started_at = datetime('now') WHERE id = ?").run(ride.id);
    logEvent(ride.id, 'started');
    notifyUser(ride.rider_id, { type: 'ride_started', title: 'Ride started', body: 'Enjoy your trip!', data: { rideId: ride.id } });
    res.json({ message: 'Ride started.' });
  })
);

// POST /api/rides/:id/complete
router.post(
  '/:id/complete',
  requireAuth,
  requireDriverEnabled,
  asyncHandler(async (req, res) => {
    const ride = getRideOrFail(req.params.id);
    if (ride.driver_id !== req.user.id) return res.status(403).json({ error: 'Only the assigned driver can do this.' });
    if (ride.status !== 'in_progress') return res.status(409).json({ error: 'Ride is not in progress.' });

    // Settle payment first: if the rider's wallet can't cover a wallet-paid
    // ride, this throws and the ride stays "in_progress" rather than being
    // marked completed with no successful payment behind it.
    settleRide(ride);
    db.prepare("UPDATE rides SET status = 'completed', completed_at = datetime('now') WHERE id = ?").run(ride.id);
    logEvent(ride.id, 'completed');

    const updated = getRideOrFail(ride.id);
    notifyUser(ride.rider_id, { type: 'ride_completed', title: 'Ride completed', body: `Total fare: PKR ${updated.final_fare}. Rate your driver!`, data: { rideId: ride.id } });
    res.json({ ride: updated });
  })
);

// POST /api/rides/:id/cancel
router.post('/:id/cancel', requireAuth, (req, res) => {
  const ride = getRideOrFail(req.params.id);
  assertParty(ride, req.user.id, req.user.is_admin);
  if (['completed', 'cancelled'].includes(ride.status)) return res.status(409).json({ error: 'Ride already finished.' });

  db.prepare(
    "UPDATE rides SET status = 'cancelled', cancelled_by = ?, cancel_reason = ?, cancelled_at = datetime('now') WHERE id = ?"
  ).run(req.user.id, req.body.reason || null, ride.id);
  logEvent(ride.id, 'cancelled', { meta: { by: req.user.id, reason: req.body.reason } });

  const other = ride.rider_id === req.user.id ? ride.driver_id : ride.rider_id;
  if (other) notifyUser(other, { type: 'ride_cancelled', title: 'Ride cancelled', body: req.body.reason || 'The ride was cancelled.', data: { rideId: ride.id } });
  res.json({ message: 'Ride cancelled.' });
});

// POST /api/rides/:id/rate { stars, review }
router.post(
  '/:id/rate',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ride = getRideOrFail(req.params.id);
    assertParty(ride, req.user.id, req.user.is_admin);
    if (ride.status !== 'completed') return res.status(409).json({ error: 'You can only rate a completed ride.' });

    const stars = Number(req.body.stars);
    if (!stars || stars < 1 || stars > 5) return res.status(400).json({ error: 'Stars must be between 1 and 5.' });
    const rateeId = req.user.id === ride.rider_id ? ride.driver_id : ride.rider_id;

    try {
      db.prepare('INSERT INTO ratings (ride_id, rater_id, ratee_id, stars, review) VALUES (?, ?, ?, ?, ?)').run(
        ride.id,
        req.user.id,
        rateeId,
        stars,
        req.body.review || null
      );
    } catch {
      return res.status(409).json({ error: 'You already rated this ride.' });
    }

    const agg = db.prepare('SELECT AVG(stars) AS avg, COUNT(*) AS n FROM ratings WHERE ratee_id = ?').get(rateeId);
    db.prepare('UPDATE users SET rating_avg = ?, rating_count = ? WHERE id = ?').run(
      Math.round(agg.avg * 10) / 10,
      agg.n,
      rateeId
    );
    res.status(201).json({ message: 'Thanks for your feedback.' });
  })
);

module.exports = router;
