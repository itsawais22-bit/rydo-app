// Populates a fresh database with the fixed configuration RYDO needs to run
// (fare rules, traffic multipliers, one admin account) plus a small set of
// demo riders/drivers so the app has something to look at immediately after
// setup, before a real user has signed up. Safe to run more than once.
const bcrypt = require('bcryptjs');
const db = require('./index');

function upsertUser({ name, email, phone, password, isAdmin = 0, isDriver = 0, mode = 'rider' }) {
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) return existing.id;
  const hash = bcrypt.hashSync(password, 10);
  const info = db
    .prepare(
      `INSERT INTO users (name, email, phone, password_hash, is_admin, is_driver_enabled, active_mode, phone_verified)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
    )
    .run(name, email, phone, hash, isAdmin, isDriver, mode);
  return info.lastInsertRowid;
}

function seedFareConfig() {
  const rows = [
    { vehicle_type: 'bike', base_fare: 60, per_km: 20, per_min_wait: 2, min_fare: 80 },
    { vehicle_type: 'rickshaw', base_fare: 90, per_km: 32, per_min_wait: 3, min_fare: 130 },
    { vehicle_type: 'car', base_fare: 150, per_km: 48, per_min_wait: 4, min_fare: 220 },
  ];
  const stmt = db.prepare(
    `INSERT INTO fare_config (vehicle_type, base_fare, per_km, per_min_wait, min_fare)
     VALUES (@vehicle_type, @base_fare, @per_km, @per_min_wait, @min_fare)
     ON CONFLICT(vehicle_type) DO NOTHING`
  );
  rows.forEach((r) => stmt.run(r));
}

function seedTrafficLevels() {
  const rows = [
    { level: 'low', multiplier: 1.0, extra_per_min: 0 },
    { level: 'medium', multiplier: 1.12, extra_per_min: 1.5 },
    { level: 'high', multiplier: 1.3, extra_per_min: 3 },
    { level: 'severe', multiplier: 1.55, extra_per_min: 5 },
  ];
  const stmt = db.prepare(
    `INSERT INTO traffic_levels (level, multiplier, extra_per_min)
     VALUES (@level, @multiplier, @extra_per_min)
     ON CONFLICT(level) DO NOTHING`
  );
  rows.forEach((r) => stmt.run(r));
}

function setDriverStatus(userId, { vehicleType, lat, lng, online = 1 }) {
  db.prepare(
    `INSERT INTO driver_status (user_id, is_online, vehicle_type, lat, lng, heading)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET is_online = excluded.is_online,
       vehicle_type = excluded.vehicle_type, lat = excluded.lat, lng = excluded.lng`
  ).run(userId, online, vehicleType, lat, lng, Math.random() * 360);
}

function approveDriverApp(userId, vehicleType, plate) {
  const existing = db.prepare('SELECT id FROM driver_applications WHERE user_id = ?').get(userId);
  if (existing) return;
  db.prepare(
    `INSERT INTO driver_applications
       (user_id, cnic_number, cnic_doc_path, license_number, license_doc_path,
        vehicle_type, vehicle_make, vehicle_model, vehicle_plate, vehicle_doc_path, status, reviewed_at)
     VALUES (?, '00000-0000000-0', 'seed', 'LIC-0000', 'seed', ?, 'Demo', 'Demo', ?, 'seed', 'approved', datetime('now'))`
  ).run(userId, vehicleType, plate);
}

function run() {
  seedFareConfig();
  seedTrafficLevels();

  const adminId = upsertUser({
    name: 'RYDO Admin',
    email: 'admin@rydo.app',
    phone: '+92300admin01',
    password: 'Admin@123',
    isAdmin: 1,
  });

  const rider = upsertUser({
    name: 'Ayesha Khan',
    email: 'rider@rydo.app',
    phone: '+923001234567',
    password: 'Rider@123',
  });

  // Demo drivers around Islamabad (F-10 / Blue Area) so Smart Driver Finder
  // has verified, online results to show right after a fresh install.
  const demoDrivers = [
    { name: 'Bilal Ahmed', email: 'driver.car@rydo.app', phone: '+923001112222', vehicleType: 'car', plate: 'ICT-101', lat: 33.6996, lng: 73.0498 },
    { name: 'Hamza Tariq', email: 'driver.bike@rydo.app', phone: '+923001113333', vehicleType: 'bike', plate: 'ICT-202', lat: 33.7089, lng: 73.0552 },
    { name: 'Usman Raza', email: 'driver.rick@rydo.app', phone: '+923001114444', vehicleType: 'rickshaw', plate: 'ICT-303', lat: 33.6938, lng: 73.0415 },
  ];

  demoDrivers.forEach((d) => {
    const id = upsertUser({
      name: d.name,
      email: d.email,
      phone: d.phone,
      password: 'Driver@123',
      isDriver: 1,
      mode: 'driver',
    });
    approveDriverApp(id, d.vehicleType, d.plate);
    setDriverStatus(id, { vehicleType: d.vehicleType, lat: d.lat, lng: d.lng });
    db.prepare('UPDATE users SET rating_avg = ?, rating_count = ? WHERE id = ?').run(
      4.6 + Math.random() * 0.4,
      Math.floor(20 + Math.random() * 180),
      id
    );
  });

  console.log('Seed complete.');
  console.log('  Admin   -> admin@rydo.app / Admin@123');
  console.log('  Rider   -> rider@rydo.app / Rider@123');
  console.log('  Drivers -> driver.car@rydo.app / driver.bike@rydo.app / driver.rick@rydo.app (password: Driver@123)');
  return { adminId, rider };
}

if (require.main === module) {
  run();
}

module.exports = run;
