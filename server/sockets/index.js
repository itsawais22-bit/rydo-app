// Real-time layer for live tracking + notifications. Every connected socket
// joins a room named after its user id, so the REST routes can push an
// event to "whoever is logged in as user 7" without tracking socket ids.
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

    // A driver's phone/browser streams its position while online; we fan it
    // out to anyone watching that driver's active ride (the rider room).
    socket.on('driver:location', ({ lat, lng, heading, rideId }) => {
      if (!rideId) return;
      const ride = db.prepare('SELECT rider_id, driver_id FROM rides WHERE id = ?').get(rideId);
      if (!ride || ride.driver_id !== socket.userId) return;
      io.to(roomFor(ride.rider_id)).emit('ride:driver_location', { rideId, lat, lng, heading });
    });
  });
}

/** Persists an in-app notification AND pushes it live if the user is connected. */
function notifyUser(userId, { type, title, body, data }) {
  db.prepare('INSERT INTO notifications (user_id, type, title, body, data) VALUES (?, ?, ?, ?, ?)').run(
    userId,
    type,
    title,
    body,
    data ? JSON.stringify(data) : null
  );
  if (ioRef) ioRef.to(roomFor(userId)).emit('notification', { type, title, body, data });
}

/** Emits a raw event to a user's room without writing a notification row —
 * used for high-frequency / ephemeral updates like live offer lists. */
function emitToUser(userId, event, payload) {
  if (ioRef) ioRef.to(roomFor(userId)).emit(event, payload);
}

module.exports = { init, notifyUser, emitToUser };
