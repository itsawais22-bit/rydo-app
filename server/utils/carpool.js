const db = require('../db');
const config = require('../config');
const { distanceKm, bearing, angleDiff } = require('./geo');
const { round2 } = require('./fare');

const CARPOOL_DISCOUNT = 0.25;
const MAX_GROUP_SIZE = 3;
const BEARING_TOLERANCE_DEG = 35;

function routeSimilar(a, b) {
  const pickupClose = distanceKm({ lat: a.pickup_lat, lng: a.pickup_lng }, { lat: b.pickup_lat, lng: b.pickup_lng }) <= config.carpoolMatchRadiusKm;
  const dropClose = distanceKm({ lat: a.drop_lat, lng: a.drop_lng }, { lat: b.drop_lat, lng: b.drop_lng }) <= config.carpoolMatchRadiusKm;
  const bearingA = bearing({ lat: a.pickup_lat, lng: a.pickup_lng }, { lat: a.drop_lat, lng: a.drop_lng });
  const bearingB = bearing({ lat: b.pickup_lat, lng: b.pickup_lng }, { lat: b.drop_lat, lng: b.drop_lng });
  const directionsAligned = angleDiff(bearingA, bearingB) <= BEARING_TOLERANCE_DEG;
  return pickupClose && dropClose && directionsAligned;
}

async function resequenceGroup(groupId) {
  const rides = await db.all('SELECT * FROM rides WHERE carpool_group_id = ?', [groupId]);
  if (rides.length === 0) return;

  const ordered = [];
  const remaining = [...rides];
  let cursor = { lat: remaining[0].pickup_lat, lng: remaining[0].pickup_lng };
  while (remaining.length) {
    remaining.sort(
      (a, b) =>
        distanceKm(cursor, { lat: a.pickup_lat, lng: a.pickup_lng }) -
        distanceKm(cursor, { lat: b.pickup_lat, lng: b.pickup_lng })
    );
    const next = remaining.shift();
    ordered.push(next);
    cursor = { lat: next.pickup_lat, lng: next.pickup_lng };
  }

  for (let index = 0; index < ordered.length; index++) {
    const ride = ordered[index];
    const discounted = round2(Number(ride.fare_estimate) * (1 - CARPOOL_DISCOUNT));
    await db.query('UPDATE rides SET pickup_sequence = ?, fare_estimate = ? WHERE id = ?', [index + 1, discounted, ride.id]);
  }
}

async function tryMatchCarpool(ride) {
  if (ride.vehicle_type !== 'car' || !ride.carpool_enabled) return null;

  const candidates = await db.all(
    `SELECT * FROM rides
     WHERE carpool_enabled = 1 AND vehicle_type = 'car' AND id != ?
       AND status IN ('requested','negotiating') AND rider_id != ?
       AND (carpool_group_id IS NULL OR carpool_group_id IN (
         SELECT id FROM carpool_groups WHERE status = 'forming'
       ))`,
    [ride.id, ride.rider_id]
  );

  for (const candidate of candidates) {
    if (!routeSimilar(ride, candidate)) continue;

    let groupId = candidate.carpool_group_id;
    if (groupId) {
      const row = await db.get('SELECT COUNT(*) AS n FROM rides WHERE carpool_group_id = ?', [groupId]);
      if (Number(row.n) >= MAX_GROUP_SIZE) continue;
    } else {
      const info = await db.run("INSERT INTO carpool_groups (vehicle_type, status) VALUES ('car', 'forming') RETURNING id");
      groupId = info.lastInsertRowid;
      await db.query('UPDATE rides SET carpool_group_id = ? WHERE id = ?', [groupId, candidate.id]);
    }

    await db.query('UPDATE rides SET carpool_group_id = ? WHERE id = ?', [groupId, ride.id]);
    await resequenceGroup(groupId);
    return groupId;
  }

  return null;
}

module.exports = { tryMatchCarpool, resequenceGroup, routeSimilar };
