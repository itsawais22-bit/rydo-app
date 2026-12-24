// The "Hybrid Fare Calculator": every ride's price is built from named,
// visible line items instead of one opaque number, and the same function
// backs both the rider's estimate and the admin's fare-config preview.
const db = require('../db');

function getFareConfig(vehicleType) {
  const row = db.prepare('SELECT * FROM fare_config WHERE vehicle_type = ?').get(vehicleType);
  if (!row) throw new Error(`No fare configuration for vehicle type "${vehicleType}"`);
  return row;
}

function getTrafficLevel(level) {
  const row = db.prepare('SELECT * FROM traffic_levels WHERE level = ?').get(level);
  return row || { level: 'medium', multiplier: 1, extra_per_min: 0 };
}

/**
 * Builds a transparent fare breakdown.
 * @param {number} distanceKm  road distance for the trip
 * @param {number} durationMin expected on-road minutes (already traffic-adjusted for ETA display)
 * @param {string} vehicleType bike | rickshaw | car
 * @param {string} trafficLevel low | medium | high | severe
 * @param {number} waitMin     minutes the driver has already waited (0 for a fresh estimate)
 */
function calculateFare({ distanceKm, durationMin, vehicleType, trafficLevel = 'medium', waitMin = 0 }) {
  const cfg = getFareConfig(vehicleType);
  const traffic = getTrafficLevel(trafficLevel);

  const base = cfg.base_fare;
  const distanceCharge = round2(distanceKm * cfg.per_km);
  const waitingCharge = round2(waitMin * cfg.per_min_wait);
  // Severe traffic doesn't just slow the trip down — it costs the driver
  // real time, so a per-minute compensation line is added on top of the
  // normal distance multiplier rather than being hidden inside it.
  const trafficMultiplierAmount = round2((base + distanceCharge) * (traffic.multiplier - 1));
  const trafficCompensation = round2(durationMin * traffic.extra_per_min);

  const subtotal = base + distanceCharge + waitingCharge + trafficMultiplierAmount + trafficCompensation;
  const total = Math.max(round2(subtotal), cfg.min_fare);

  return {
    vehicleType,
    trafficLevel: traffic.level,
    breakdown: [
      { label: 'Base fare', amount: round2(base) },
      { label: `Distance (${distanceKm.toFixed(1)} km)`, amount: distanceCharge },
      { label: 'Waiting time', amount: waitingCharge },
      { label: `Traffic adjustment (${traffic.level})`, amount: round2(trafficMultiplierAmount + trafficCompensation) },
    ],
    minFare: cfg.min_fare,
    total,
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

module.exports = { calculateFare, getFareConfig, getTrafficLevel, round2 };
