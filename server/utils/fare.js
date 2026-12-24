const db = require('../db');

async function getFareConfig(vehicleType) {
  const row = await db.get('SELECT * FROM fare_config WHERE vehicle_type = ?', [vehicleType]);
  if (!row) throw new Error(`No fare configuration for vehicle type "${vehicleType}"`);
  return row;
}

async function getTrafficLevel(level) {
  const row = await db.get('SELECT * FROM traffic_levels WHERE level = ?', [level]);
  return row || { level: 'medium', multiplier: 1, extra_per_min: 0 };
}

async function calculateFare({ distanceKm, durationMin, vehicleType, trafficLevel = 'medium', waitMin = 0 }) {
  const cfg = await getFareConfig(vehicleType);
  const traffic = await getTrafficLevel(trafficLevel);

  const base = Number(cfg.base_fare);
  const distanceCharge = round2(distanceKm * Number(cfg.per_km));
  const waitingCharge = round2(waitMin * Number(cfg.per_min_wait));
  const trafficMultiplierAmount = round2((base + distanceCharge) * (Number(traffic.multiplier) - 1));
  const trafficCompensation = round2(durationMin * Number(traffic.extra_per_min));

  const subtotal = base + distanceCharge + waitingCharge + trafficMultiplierAmount + trafficCompensation;
  const total = Math.max(round2(subtotal), Number(cfg.min_fare));

  return {
    vehicleType,
    trafficLevel: traffic.level,
    breakdown: [
      { label: 'Base fare', amount: round2(base) },
      { label: `Distance (${distanceKm.toFixed(1)} km)`, amount: distanceCharge },
      { label: 'Waiting time', amount: waitingCharge },
      { label: `Traffic adjustment (${traffic.level})`, amount: round2(trafficMultiplierAmount + trafficCompensation) },
    ],
    minFare: Number(cfg.min_fare),
    total,
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

module.exports = { calculateFare, getFareConfig, getTrafficLevel, round2 };
