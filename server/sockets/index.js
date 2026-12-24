const jwt = require('jsonwebtoken');
const config = require('../config');
const db = require('../db');

let ioRef = null;

function roomFor(userId) {
  return `user:${userId}`;
}

function init(io) {
  ioRef = io;

  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) return next(new Error('Missing auth token'));
      const payload = jwt.verify(token, config.jwtSecret);
      socket.userId = payload.sub;
      next();
    } catch {
      next(new Error('Invalid auth token'));
    }
  });

  io.on('connection', (socket) => {
    socket.join(roomFor(socket.userId));

    socket.on('driver:location', async ({ lat, lng, heading, rideId }) => {
      if (!rideId) return;
      try {
        const ride = await db.get('SELECT rider_id, driver_id FROM rides WHERE id = ?', [rideId]);
        if (!ride || ride.driver_id !== socket.userId) return;
        io.to(roomFor(ride.rider_id)).emit('ride:driver_location', { rideId, lat, lng, heading });
      } catch (err) {
        console.error('driver:location error:', err.message);
      }
    });
  });
}

async function notifyUser(userId, { type, title, body, data }) {
  try {
    await db.query('INSERT INTO notifications (user_id, type, title, body, data) VALUES (?, ?, ?, ?, ?)', [
      userId,
      type,
      title,
      body,
      data ? JSON.stringify(data) : null,
    ]);
  } catch (err) {
    console.error('notifyUser error:', err.message);
  }
  if (ioRef) ioRef.to(roomFor(userId)).emit('notification', { type, title, body, data });
}

function emitToUser(userId, event, payload) {
  if (ioRef) ioRef.to(roomFor(userId)).emit(event, payload);
}

module.exports = { init, notifyUser, emitToUser };
