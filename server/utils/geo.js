// Small, dependency-free geometry helpers shared by fare calculation, the
// driver finder, and the carpool matcher.

const EARTH_RADIUS_KM = 6371;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

/** Great-circle distance between two lat/lng points, in kilometres. */
function distanceKm(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const h =
    Math.sin(dLat / 2) ** 2 + Math.sin(dLng / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  const c = 2 * Math.asin(Math.min(1, Math.sqrt(h)));
  return EARTH_RADIUS_KM * c;
}

/** Compass bearing (0-360) travelling from a to b. Used to compare routes. */
function bearing(a, b) {
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const dLng = toRad(b.lng - a.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  const deg = (Math.atan2(y, x) * 180) / Math.PI;
  return (deg + 360) % 360;
}

/** Road distance is always a bit longer than a straight line; a simple,
 * transparent fudge factor stands in for a real routing engine. */
function roadDistanceKm(straightLineKm) {
  return straightLineKm * 1.3;
}

/** Average city speeds (km/h) per vehicle type, used for ETA estimates. */
const AVERAGE_SPEED_KMH = { bike: 32, rickshaw: 26, car: 30 };

function estimateDurationMin(distanceKmValue, vehicleType, trafficMultiplier = 1) {
  const speed = AVERAGE_SPEED_KMH[vehicleType] || 28;
  const hours = (distanceKmValue / speed) * trafficMultiplier;
  return Math.max(3, Math.round(hours * 60));
}

/** Smallest angle (0-180) between two bearings — how "similar" two routes are. */
function angleDiff(a, b) {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

module.exports = { distanceKm, bearing, roadDistanceKm, estimateDurationMin, angleDiff, AVERAGE_SPEED_KMH };
