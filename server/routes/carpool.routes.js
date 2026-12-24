const express = require('express');
const db = require('../db');
const { asyncHandler } = require('../middleware/errorHandler');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.get(
  '/:groupId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const group = await db.get('SELECT * FROM carpool_groups WHERE id = ?', [req.params.groupId]);
    if (!group) return res.status(404).json({ error: 'Carpool group not found.' });

    const rides = await db.all(
      `SELECT r.id, r.rider_id, r.status, r.pickup_label, r.drop_label, r.pickup_sequence,
              r.fare_estimate, u.name AS rider_name
       FROM rides r JOIN users u ON u.id = r.rider_id
       WHERE r.carpool_group_id = ? ORDER BY r.pickup_sequence ASC`,
      [group.id]
    );

    const isMember = rides.some((r) => r.rider_id === req.user.id) || group.driver_id === req.user.id;
    if (!isMember && !req.user.is_admin) return res.status(403).json({ error: 'You are not part of this carpool group.' });

    res.json({ group, passengers: rides });
  })
);

module.exports = router;
