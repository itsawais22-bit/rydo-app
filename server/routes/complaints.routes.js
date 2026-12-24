const express = require('express');
const db = require('../db');
const { asyncHandler } = require('../middleware/errorHandler');
const { requireAuth } = require('../middleware/auth');
const { firstMissing } = require('../utils/validators');

const router = express.Router();

router.post(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { category, description, rideId, againstUserId } = req.body;
    const missing = firstMissing(req.body, ['category', 'description']);
    if (missing) return res.status(400).json({ error: missing });

    const info = await db.run(
      'INSERT INTO complaints (ride_id, complainant_id, against_user_id, category, description) VALUES (?, ?, ?, ?, ?) RETURNING id',
      [rideId || null, req.user.id, againstUserId || null, category, description]
    );

    res.status(201).json({ complaintId: info.lastInsertRowid });
  })
);

router.get(
  '/mine',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rows = await db.all('SELECT * FROM complaints WHERE complainant_id = ? ORDER BY id DESC', [req.user.id]);
    res.json({ complaints: rows });
  })
);

module.exports = router;
