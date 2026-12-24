const express = require('express');
const db = require('../db');
const config = require('../config');
const { asyncHandler } = require('../middleware/errorHandler');
const { requireAuth, requireDriverEnabled } = require('../middleware/auth');
const { uploadDocs } = require('../middleware/upload');
const { firstMissing } = require('../utils/validators');
const { distanceKm, estimateDurationMin } = require('../utils/geo');

const router = express.Router();

const DOC_FIELDS = [
  { name: 'cnicDoc', maxCount: 1 },
  { name: 'licenseDoc', maxCount: 1 },
  { name: 'vehicleDoc', maxCount: 1 },
];

// POST /api/drivers/apply — the Driver Upgrade Request.
// Accepts the three required documents plus vehicle details. OCR-based
// autofill happens client-side (Tesseract.js reads the CNIC in the browser
// before submit); the server just stores whatever the form sends.
router.post(
  '/apply',
  requireAuth,
  uploadDocs.fields(DOC_FIELDS),
  asyncHandler(async (req, res) => {
    const pending = db
      .prepare("SELECT id FROM driver_applications WHERE user_id = ? AND status IN ('pending','approved')")
      .get(req.user.id);
    if (pending) {
      return res.status(409).json({ error: 'You already have a pending or approved driver application.' });
    }

    const missing = firstMissing(req.body, ['vehicleType', 'vehicleMake', 'vehicleModel', 'vehiclePlate']);
    if (missing) return res.status(400).json({ error: missing });
    if (!['bike', 'rickshaw', 'car'].includes(req.body.vehicleType)) {
      return res.status(400).json({ error: 'Vehicle type must be bike, rickshaw, or car.' });
    }
    const files = req.files || {};
    if (!files.cnicDoc || !files.licenseDoc || !files.vehicleDoc) {
      return res.status(400).json({ error: 'CNIC, driving license, and vehicle registration documents are all required.' });
    }

    const info = db
      .prepare(
        `INSERT INTO driver_applications
           (user_id, cnic_number, cnic_doc_path, license_number, license_doc_path,
            vehicle_type, vehicle_make, vehicle_model, vehicle_plate, vehicle_doc_path)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        req.user.id,
        req.body.cnicNumber || null,
        `/uploads/docs/${files.cnicDoc[0].filename}`,
        req.body.licenseNumber || null,
        `/uploads/docs/${files.licenseDoc[0].filename}`,
        req.body.vehicleType,
        req.body.vehicleMake,
        req.body.vehicleModel,
        req.body.vehiclePlate,
        `/uploads/docs/${files.vehicleDoc[0].filename}`
      );

    res.status(201).json({ applicationId: info.lastInsertRowid, status: 'pending' });
  })
);

// GET /api/drivers/application/me
router.get('/application/me', requireAuth, (req, res) => {
  const app = db
    .prepare('SELECT * FROM driver_applications WHERE user_id = ? ORDER BY id DESC LIMIT 1')
    .get(req.user.id);
  res.json({ application: app || null });
});

// GET /api/drivers/status/me
router.get('/status/me', requireAuth, requireDriverEnabled, (req, res) => {
  const status = db.prepare('SELECT * FROM driver_status WHERE user_id = ?').get(req.user.id);
  res.json({ status: status || null });
});

// POST /api/drivers/status { online, lat, lng, heading }
router.post('/status', requireAuth, requireDriverEnabled, (req, res) => {
  const { online, lat, lng, heading } = req.body;
  const driverApp = db
    .prepare("SELECT vehicle_type FROM driver_applications WHERE user_id = ? AND status = 'approved'")
    .get(req.user.id);

  db.prepare(
    `INSERT INTO driver_status (user_id, is_online, vehicle_type, lat, lng, heading, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET is_online = excluded.is_online, lat = excluded.lat,
       lng = excluded.lng, heading = excluded.heading, updated_at = datetime('now')`
  ).run(req.user.id, online ? 1 : 0, driverApp?.vehicle_type, lat ?? null, lng ?? null, heading ?? 0);

  res.json({ online: !!online });
});

// GET /api/drivers/nearby?lat=&lng=&vehicleType=
// Smart Driver Finder: only verified (approved), online drivers within the
// configured radius, enriched with live distance, rating, and ETA.
router.get('/nearby', requireAuth, (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const vehicleType = req.query.vehicleType;
  if (Number.isNaN(lat) || Number.isNaN(lng)) return res.status(400).json({ error: 'lat and lng are required.' });

  let rows = db
    .prepare(
      `SELECT u.id, u.name, u.avatar_path, u.rating_avg, u.rating_count,
              ds.lat, ds.lng, ds.vehicle_type, da.vehicle_make, da.vehicle_model, da.vehicle_plate
       FROM driver_status ds
       JOIN users u ON u.id = ds.user_id
       JOIN driver_applications da ON da.user_id = u.id AND da.status = 'approved'
       WHERE ds.is_online = 1 AND u.status = 'active' AND u.id != ?
         AND u.id NOT IN (
           SELECT driver_id FROM rides WHERE driver_id IS NOT NULL AND status NOT IN ('completed','cancelled')
         )`
    )
    .all(req.user.id);

  if (vehicleType) rows = rows.filter((d) => d.vehicle_type === vehicleType);

  const enriched = rows
    .map((d) => {
      const km = distanceKm({ lat, lng }, { lat: d.lat, lng: d.lng });
      return { ...d, distanceKm: Math.round(km * 10) / 10, etaMin: estimateDurationMin(km, d.vehicle_type) };
    })
    .filter((d) => d.distanceKm <= config.driverSearchRadiusKm)
    .sort((a, b) => a.distanceKm - b.distanceKm);

  res.json({ drivers: enriched });
});

module.exports = router;
