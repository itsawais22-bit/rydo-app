// Populates a fresh Neon Postgres database with the fixed configuration RYDO
// needs to run (fare rules, traffic multipliers, one admin account) plus a
// small set of demo riders/drivers. Safe to run more than once.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env.local') });
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

const bcrypt = require('bcryptjs');
const db = require('./index');

async function upsertUser({ name, email, phone, password, isAdmin = 0, isDriver = 0, mode = 'rider' }) {
  const existing = await db.get('SELECT id FROM users WHERE email = ?', [email]);
  if (existing) return existing.id;
  const hash = bcrypt.hashSync(password, 10);
  const info = await db.run(
    `INSERT INTO users (name, email, phone, password_hash, is_admin, is_driver_enabled, active_mode, phone_verified)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1) RETURNING id`,
    [name, email, phone, hash, isAdmin, isDriver, mode]
  );
  return info.lastInsertRowid;
}

async function seedFareConfig() {
  const rows = [
    ['bike', 60, 20, 2, 80],
    ['rickshaw', 90, 32, 3, 130],
    ['car', 150, 48, 4, 220],
  ];
  for (const r of rows) {
    await db.query(
      `INSERT INTO fare_config (vehicle_type, base_fare, per_km, per_min_wait, min_fare)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (vehicle_type) DO NOTHING`,
      r
    );
  }
}

async function seedTrafficLevels() {
  const rows = [
    ['low', 1.0, 0],
    ['medium', 1.12, 1.5],
    ['high', 1.3, 3],
    ['severe', 1.55, 5],
  ];
  for (const r of rows) {
    await db.query(
      `INSERT INTO traffic_levels (level, multiplier, extra_per_min)
       VALUES (?, ?, ?)
       ON CONFLICT (level) DO NOTHING`,
      r
    );
  }
}

async function setDriverStatus(userId, { vehicleType, lat, lng, online = 1 }) {
  await db.query(
    `INSERT INTO driver_status (user_id, is_online, vehicle_type, lat, lng, heading)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET
       is_online = EXCLUDED.is_online,
       vehicle_type = EXCLUDED.vehicle_type,
       lat = EXCLUDED.lat,
       lng = EXCLUDED.lng`,
    [userId, online, vehicleType, lat, lng, Math.random() * 360]
  );
}

async function approveDriverApp(userId, vehicleType, plate) {
  const existing = await db.get('SELECT id FROM driver_applications WHERE user_id = ?', [userId]);
  if (existing) return;
  await db.run(
    `INSERT INTO driver_applications
       (user_id, cnic_number, cnic_doc_path, license_number, license_doc_path,
        vehicle_type, vehicle_make, vehicle_model, vehicle_plate, vehicle_doc_path, status, reviewed_at)
     VALUES (?, '00000-0000000-0', 'seed', 'LIC-0000', 'seed', ?, 'Demo', 'Demo', ?, 'seed', 'approved', NOW()::text)
     RETURNING id`,
    [userId, vehicleType, plate]
  );
}

async function run() {
  await db.initSchema();
  await seedFareConfig();
  await seedTrafficLevels();

  const adminId = await upsertUser({
    name: 'RYDO Admin',
    email: 'admin@rydo.app',
    phone: '+92300admin01',
    password: 'Admin@123',
    isAdmin: 1,
  });

  const rider = await upsertUser({
    name: 'Ayesha Khan',
    email: 'rider@rydo.app',
    phone: '+923001234567',
    password: 'Rider@123',
  });

  const demoDrivers = [
    { name: 'Bilal Ahmed', email: 'driver.car@rydo.app', phone: '+923001112222', vehicleType: 'car', plate: 'ICT-101', lat: 33.6996, lng: 73.0498 },
    { name: 'Hamza Tariq', email: 'driver.bike@rydo.app', phone: '+923001113333', vehicleType: 'bike', plate: 'ICT-202', lat: 33.7089, lng: 73.0552 },
    { name: 'Usman Raza', email: 'driver.rick@rydo.app', phone: '+923001114444', vehicleType: 'rickshaw', plate: 'ICT-303', lat: 33.6938, lng: 73.0415 },
  ];

  for (const d of demoDrivers) {
    const id = await upsertUser({
      name: d.name,
      email: d.email,
      phone: d.phone,
      password: 'Driver@123',
      isDriver: 1,
      mode: 'driver',
    });
    await approveDriverApp(id, d.vehicleType, d.plate);
    await setDriverStatus(id, { vehicleType: d.vehicleType, lat: d.lat, lng: d.lng });
    await db.query('UPDATE users SET rating_avg = ?, rating_count = ? WHERE id = ?', [
      4.6 + Math.random() * 0.4,
      Math.floor(20 + Math.random() * 180),
      id,
    ]);
  }

  console.log('Seed complete.');
  console.log('  Admin   -> admin@rydo.app / Admin@123');
  console.log('  Rider   -> rider@rydo.app / Rider@123');
  console.log('  Drivers -> driver.car@rydo.app / driver.bike@rydo.app / driver.rick@rydo.app (password: Driver@123)');
  return { adminId, rider };
}

if (require.main === module) {
  run()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exit(1);
    });
}

module.exports = run;
