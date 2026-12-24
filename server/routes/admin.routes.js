const express = require('express');
const db = require('../db');
const config = require('../config');
const { asyncHandler } = require('../middleware/errorHandler');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { round2 } = require('../utils/fare');
const { notifyUser } = require('../sockets');

const router = express.Router();
router.use(requireAuth, requireAdmin);

// GET /api/admin/stats
router.get('/stats', (req, res) => {
  const totalUsers = db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_admin = 0').get().n;
  const totalDrivers = db.prepare('SELECT COUNT(*) AS n FROM driver_applications WHERE status = \'approved\'').get().n;
  const pendingDrivers = db.prepare("SELECT COUNT(*) AS n FROM driver_applications WHERE status = 'pending'").get().n;
  const activeRides = db.prepare("SELECT COUNT(*) AS n FROM rides WHERE status NOT IN ('completed','cancelled')").get().n;
  const completedRides = db.prepare("SELECT COUNT(*) AS n FROM rides WHERE status = 'completed'").get().n;
  const revenueRow = db
    .prepare("SELECT COALESCE(SUM(final_fare), 0) AS gross FROM rides WHERE status = 'completed' AND payment_status = 'paid'")
    .get();
  const revenue = round2(revenueRow.gross * (config.platformCommissionPercent / 100));
  const openComplaints = db.prepare("SELECT COUNT(*) AS n FROM complaints WHERE status = 'open'").get().n;

  const dailyRides = db
    .prepare(
      `SELECT date(requested_at) AS day, COUNT(*) AS rides
       FROM rides WHERE requested_at >= date('now', '-13 day')
       GROUP BY day ORDER BY day ASC`
    )
    .all();

  res.json({ totalUsers, totalDrivers, pendingDrivers, activeRides, completedRides, revenue, openComplaints, dailyRides });
});

// GET /api/admin/users?query=&status=
router.get('/users', (req, res) => {
  const { query, status } = req.query;
  let sql = 'SELECT id, name, email, phone, status, is_driver_enabled, rating_avg, rating_count, wallet_balance, created_at FROM users WHERE is_admin = 0';
  const params = [];
  if (query) {
    sql += ' AND (name LIKE ? OR email LIKE ? OR phone LIKE ?)';
    params.push(`%${query}%`, `%${query}%`, `%${query}%`);
  }
  if (status) {
    sql += ' AND status = ?';
    params.push(status);
  }
  sql += ' ORDER BY id DESC LIMIT 200';
  res.json({ users: db.prepare(sql).all(...params) });
});

// POST /api/admin/users/:id/suspend { suspend: boolean }
router.post('/users/:id/suspend', (req, res) => {
  const status = req.body.suspend ? 'suspended' : 'active';
  db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, req.params.id);
  res.json({ status });
});

// GET /api/admin/drivers/applications?status=pending
router.get('/drivers/applications', (req, res) => {
  const status = req.query.status || 'pending';
  const rows = db
    .prepare(
      `SELECT da.*, u.name AS applicant_name, u.email, u.phone
       FROM driver_applications da JOIN users u ON u.id = da.user_id
       WHERE da.status = ? ORDER BY da.id DESC`
    )
    .all(status);
  res.json({ applications: rows });
});

// POST /api/admin/drivers/applications/:id/approve
router.post(
  '/drivers/applications/:id/approve',
  asyncHandler(async (req, res) => {
    const app = db.prepare('SELECT * FROM driver_applications WHERE id = ?').get(req.params.id);
    if (!app) return res.status(404).json({ error: 'Application not found.' });
    if (app.status !== 'pending') return res.status(409).json({ error: 'Application already reviewed.' });

    db.prepare("UPDATE driver_applications SET status = 'approved', reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?").run(req.user.id, app.id);
    db.prepare('UPDATE users SET is_driver_enabled = 1 WHERE id = ?').run(app.user_id);
    db.prepare(
      `INSERT INTO driver_status (user_id, vehicle_type) VALUES (?, ?)
       ON CONFLICT(user_id) DO UPDATE SET vehicle_type = excluded.vehicle_type`
    ).run(app.user_id, app.vehicle_type);

    notifyUser(app.user_id, { type: 'driver_approved', title: 'You are now a RYDO driver!', body: 'Your documents were verified. Switch to Driver Mode to go online.' });
    res.json({ message: 'Application approved.' });
  })
);

// POST /api/admin/drivers/applications/:id/reject { reason }
router.post(
  '/drivers/applications/:id/reject',
  asyncHandler(async (req, res) => {
    const app = db.prepare('SELECT * FROM driver_applications WHERE id = ?').get(req.params.id);
    if (!app) return res.status(404).json({ error: 'Application not found.' });
    if (app.status !== 'pending') return res.status(409).json({ error: 'Application already reviewed.' });

    db.prepare(
      "UPDATE driver_applications SET status = 'rejected', rejection_reason = ?, reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?"
    ).run(req.body.reason || 'Documents could not be verified.', req.user.id, app.id);

    notifyUser(app.user_id, { type: 'driver_rejected', title: 'Driver application rejected', body: req.body.reason || 'Documents could not be verified.' });
    res.json({ message: 'Application rejected.' });
  })
);

// GET /api/admin/rides?status=
router.get('/rides', (req, res) => {
  const { status } = req.query;
  let sql = `SELECT r.*, ru.name AS rider_name, du.name AS driver_name FROM rides r
             JOIN users ru ON ru.id = r.rider_id LEFT JOIN users du ON du.id = r.driver_id`;
  const params = [];
  if (status) {
    sql += ' WHERE r.status = ?';
    params.push(status);
  }
  sql += ' ORDER BY r.id DESC LIMIT 200';
  res.json({ rides: db.prepare(sql).all(...params) });
});

// GET /api/admin/fare-config
router.get('/fare-config', (req, res) => {
  res.json({
    fareConfig: db.prepare('SELECT * FROM fare_config').all(),
    trafficLevels: db.prepare('SELECT * FROM traffic_levels').all(),
  });
});

// PUT /api/admin/fare-config/:vehicleType
router.put('/fare-config/:vehicleType', (req, res) => {
  const { base_fare, per_km, per_min_wait, min_fare } = req.body;
  const info = db
    .prepare(
      `UPDATE fare_config SET base_fare = ?, per_km = ?, per_min_wait = ?, min_fare = ?, updated_at = datetime('now')
       WHERE vehicle_type = ?`
    )
    .run(base_fare, per_km, per_min_wait, min_fare, req.params.vehicleType);
  if (info.changes === 0) return res.status(404).json({ error: 'Unknown vehicle type.' });
  res.json({ message: 'Fare configuration updated.' });
});

// PUT /api/admin/traffic-levels/:level
router.put('/traffic-levels/:level', (req, res) => {
  const { multiplier, extra_per_min } = req.body;
  const info = db
    .prepare('UPDATE traffic_levels SET multiplier = ?, extra_per_min = ? WHERE level = ?')
    .run(multiplier, extra_per_min, req.params.level);
  if (info.changes === 0) return res.status(404).json({ error: 'Unknown traffic level.' });
  res.json({ message: 'Traffic compensation updated.' });
});

// GET /api/admin/carpool
router.get('/carpool', (req, res) => {
  const groups = db.prepare('SELECT * FROM carpool_groups ORDER BY id DESC LIMIT 100').all();
  const withMembers = groups.map((g) => ({
    ...g,
    members: db
      .prepare(
        `SELECT r.id AS ride_id, u.name, r.pickup_sequence, r.status, r.fare_estimate
         FROM rides r JOIN users u ON u.id = r.rider_id WHERE r.carpool_group_id = ? ORDER BY r.pickup_sequence`
      )
      .all(g.id),
  }));
  res.json({ groups: withMembers });
});

// GET /api/admin/complaints?status=
router.get('/complaints', (req, res) => {
  const status = req.query.status;
  let sql = `SELECT c.*, cu.name AS complainant_name, au.name AS against_name
             FROM complaints c JOIN users cu ON cu.id = c.complainant_id LEFT JOIN users au ON au.id = c.against_user_id`;
  const params = [];
  if (status) {
    sql += ' WHERE c.status = ?';
    params.push(status);
  }
  sql += ' ORDER BY c.id DESC LIMIT 200';
  res.json({ complaints: db.prepare(sql).all(...params) });
});

// POST /api/admin/complaints/:id/resolve { status, adminNotes }
router.post('/complaints/:id/resolve', (req, res) => {
  const { status, adminNotes } = req.body;
  if (!['investigating', 'resolved', 'dismissed'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status.' });
  }
  db.prepare(
    "UPDATE complaints SET status = ?, admin_notes = ?, resolved_by = ?, resolved_at = datetime('now') WHERE id = ?"
  ).run(status, adminNotes || null, req.user.id, req.params.id);
  res.json({ message: 'Complaint updated.' });
});

module.exports = router;
