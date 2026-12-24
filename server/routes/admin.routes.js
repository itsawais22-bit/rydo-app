const express = require('express');
const db = require('../db');
const config = require('../config');
const { asyncHandler } = require('../middleware/errorHandler');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { round2 } = require('../utils/fare');
const { notifyUser } = require('../sockets');

const router = express.Router();
router.use(requireAuth, requireAdmin);

router.get(
  '/stats',
  asyncHandler(async (req, res) => {
    const totalUsers = Number((await db.get('SELECT COUNT(*) AS n FROM users WHERE is_admin = 0')).n);
    const totalDrivers = Number((await db.get("SELECT COUNT(*) AS n FROM driver_applications WHERE status = 'approved'")).n);
    const pendingDrivers = Number((await db.get("SELECT COUNT(*) AS n FROM driver_applications WHERE status = 'pending'")).n);
    const activeRides = Number((await db.get("SELECT COUNT(*) AS n FROM rides WHERE status NOT IN ('completed','cancelled')")).n);
    const completedRides = Number((await db.get("SELECT COUNT(*) AS n FROM rides WHERE status = 'completed'")).n);
    const revenueRow = await db.get(
      "SELECT COALESCE(SUM(final_fare), 0) AS gross FROM rides WHERE status = 'completed' AND payment_status = 'paid'"
    );
    const revenue = round2(Number(revenueRow.gross) * (config.platformCommissionPercent / 100));
    const openComplaints = Number((await db.get("SELECT COUNT(*) AS n FROM complaints WHERE status = 'open'")).n);

    const dailyRides = await db.all(
      `SELECT SUBSTRING(requested_at FROM 1 FOR 10) AS day, COUNT(*)::int AS rides
       FROM rides
       WHERE SUBSTRING(requested_at FROM 1 FOR 10) >= (CURRENT_DATE - INTERVAL '13 days')::date::text
       GROUP BY day ORDER BY day ASC`
    );

    res.json({ totalUsers, totalDrivers, pendingDrivers, activeRides, completedRides, revenue, openComplaints, dailyRides });
  })
);

router.get(
  '/users',
  asyncHandler(async (req, res) => {
    const { query, status } = req.query;
    let sql = 'SELECT id, name, email, phone, status, is_driver_enabled, rating_avg, rating_count, wallet_balance, created_at FROM users WHERE is_admin = 0';
    const params = [];
    if (query) {
      sql += ' AND (name ILIKE ? OR email ILIKE ? OR phone ILIKE ?)';
      params.push(`%${query}%`, `%${query}%`, `%${query}%`);
    }
    if (status) {
      sql += ' AND status = ?';
      params.push(status);
    }
    sql += ' ORDER BY id DESC LIMIT 200';
    res.json({ users: await db.all(sql, params) });
  })
);

router.post(
  '/users/:id/suspend',
  asyncHandler(async (req, res) => {
    const status = req.body.suspend ? 'suspended' : 'active';
    await db.query('UPDATE users SET status = ? WHERE id = ?', [status, req.params.id]);
    res.json({ status });
  })
);

router.get(
  '/drivers/applications',
  asyncHandler(async (req, res) => {
    const status = req.query.status || 'pending';
    const rows = await db.all(
      `SELECT da.*, u.name AS applicant_name, u.email, u.phone
       FROM driver_applications da JOIN users u ON u.id = da.user_id
       WHERE da.status = ? ORDER BY da.id DESC`,
      [status]
    );
    res.json({ applications: rows });
  })
);

router.post(
  '/drivers/applications/:id/approve',
  asyncHandler(async (req, res) => {
    const app = await db.get('SELECT * FROM driver_applications WHERE id = ?', [req.params.id]);
    if (!app) return res.status(404).json({ error: 'Application not found.' });
    if (app.status !== 'pending') return res.status(409).json({ error: 'Application already reviewed.' });

    await db.query("UPDATE driver_applications SET status = 'approved', reviewed_by = ?, reviewed_at = NOW()::text WHERE id = ?", [req.user.id, app.id]);
    await db.query('UPDATE users SET is_driver_enabled = 1 WHERE id = ?', [app.user_id]);
    await db.query(
      `INSERT INTO driver_status (user_id, vehicle_type) VALUES (?, ?)
       ON CONFLICT (user_id) DO UPDATE SET vehicle_type = EXCLUDED.vehicle_type`,
      [app.user_id, app.vehicle_type]
    );

    await notifyUser(app.user_id, { type: 'driver_approved', title: 'You are now a RYDO driver', body: 'Your documents were verified. Switch to Driver Mode to go online.' });
    res.json({ message: 'Application approved.' });
  })
);

router.post(
  '/drivers/applications/:id/reject',
  asyncHandler(async (req, res) => {
    const app = await db.get('SELECT * FROM driver_applications WHERE id = ?', [req.params.id]);
    if (!app) return res.status(404).json({ error: 'Application not found.' });
    if (app.status !== 'pending') return res.status(409).json({ error: 'Application already reviewed.' });

    await db.query(
      "UPDATE driver_applications SET status = 'rejected', rejection_reason = ?, reviewed_by = ?, reviewed_at = NOW()::text WHERE id = ?",
      [req.body.reason || 'Documents could not be verified.', req.user.id, app.id]
    );

    await notifyUser(app.user_id, { type: 'driver_rejected', title: 'Driver application rejected', body: req.body.reason || 'Documents could not be verified.' });
    res.json({ message: 'Application rejected.' });
  })
);

router.get(
  '/rides',
  asyncHandler(async (req, res) => {
    const { status } = req.query;
    let sql = `SELECT r.*, ru.name AS rider_name, du.name AS driver_name FROM rides r
               JOIN users ru ON ru.id = r.rider_id LEFT JOIN users du ON du.id = r.driver_id`;
    const params = [];
    if (status) {
      sql += ' WHERE r.status = ?';
      params.push(status);
    }
    sql += ' ORDER BY r.id DESC LIMIT 200';
    res.json({ rides: await db.all(sql, params) });
  })
);

router.get(
  '/fare-config',
  asyncHandler(async (req, res) => {
    res.json({
      fareConfig: await db.all('SELECT * FROM fare_config'),
      trafficLevels: await db.all('SELECT * FROM traffic_levels'),
    });
  })
);

router.put(
  '/fare-config/:vehicleType',
  asyncHandler(async (req, res) => {
    const { base_fare, per_km, per_min_wait, min_fare } = req.body;
    const info = await db.query(
      `UPDATE fare_config SET base_fare = ?, per_km = ?, per_min_wait = ?, min_fare = ?, updated_at = NOW()::text
       WHERE vehicle_type = ?`,
      [base_fare, per_km, per_min_wait, min_fare, req.params.vehicleType]
    );
    if (info.rowCount === 0) return res.status(404).json({ error: 'Unknown vehicle type.' });
    res.json({ message: 'Fare configuration updated.' });
  })
);

router.put(
  '/traffic-levels/:level',
  asyncHandler(async (req, res) => {
    const { multiplier, extra_per_min } = req.body;
    const info = await db.query(
      'UPDATE traffic_levels SET multiplier = ?, extra_per_min = ? WHERE level = ?',
      [multiplier, extra_per_min, req.params.level]
    );
    if (info.rowCount === 0) return res.status(404).json({ error: 'Unknown traffic level.' });
    res.json({ message: 'Traffic compensation updated.' });
  })
);

router.get(
  '/carpool',
  asyncHandler(async (req, res) => {
    const groups = await db.all('SELECT * FROM carpool_groups ORDER BY id DESC LIMIT 100');
    const withMembers = [];
    for (const g of groups) {
      const members = await db.all(
        `SELECT r.id AS ride_id, u.name, r.pickup_sequence, r.status, r.fare_estimate
         FROM rides r JOIN users u ON u.id = r.rider_id WHERE r.carpool_group_id = ? ORDER BY r.pickup_sequence`,
        [g.id]
      );
      withMembers.push({ ...g, members });
    }
    res.json({ groups: withMembers });
  })
);

router.get(
  '/complaints',
  asyncHandler(async (req, res) => {
    const status = req.query.status;
    let sql = `SELECT c.*, cu.name AS complainant_name, au.name AS against_name
               FROM complaints c JOIN users cu ON cu.id = c.complainant_id LEFT JOIN users au ON au.id = c.against_user_id`;
    const params = [];
    if (status) {
      sql += ' WHERE c.status = ?';
      params.push(status);
    }
    sql += ' ORDER BY c.id DESC LIMIT 200';
    res.json({ complaints: await db.all(sql, params) });
  })
);

router.post(
  '/complaints/:id/resolve',
  asyncHandler(async (req, res) => {
    const { status, adminNotes } = req.body;
    if (!['investigating', 'resolved', 'dismissed'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status.' });
    }
    await db.query(
      "UPDATE complaints SET status = ?, admin_notes = ?, resolved_by = ?, resolved_at = NOW()::text WHERE id = ?",
      [status, adminNotes || null, req.user.id, req.params.id]
    );
    res.json({ message: 'Complaint updated.' });
  })
);

module.exports = router;
