const http = require('http');
const path = require('path');
const express = require('express');
const { Server } = require('socket.io');

const config = require('./config');
require('./db'); // opens the SQLite connection and applies schema.sql on boot
const seed = require('./db/seed');

const sockets = require('./sockets');
const { notFound, errorMiddleware } = require('./middleware/errorHandler');

const authRoutes = require('./routes/auth.routes');
const userRoutes = require('./routes/users.routes');
const driverRoutes = require('./routes/drivers.routes');
const rideRoutes = require('./routes/rides.routes');
const carpoolRoutes = require('./routes/carpool.routes');
const paymentRoutes = require('./routes/payments.routes');
const adminRoutes = require('./routes/admin.routes');
const complaintRoutes = require('./routes/complaints.routes');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
sockets.init(io);

app.use(express.json({ limit: '2mb' }));
app.use('/uploads', express.static(config.uploadsDir));
app.use(express.static(config.publicDir));

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/drivers', driverRoutes);
app.use('/api/rides', rideRoutes);
app.use('/api/carpool', carpoolRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/complaints', complaintRoutes);

app.get('/api/health', (req, res) => res.json({ ok: true, name: 'RYDO API' }));

// Friendly fallbacks for the SPA-style dashboard pages (deep links to
// rider.html, driver.html, admin.html should still serve the file, not 404).
['rider', 'driver', 'admin', 'auth'].forEach((page) => {
  app.get(`/${page}`, (req, res) => res.sendFile(path.join(config.publicDir, `${page}.html`)));
});

app.use('/api', notFound);
app.use(errorMiddleware);

// First boot on a brand-new database: seed fare config + traffic levels +
// an admin account so the app is immediately usable. Safe to call every
// time — every insert is "only if it doesn't already exist".
try {
  seed();
} catch (err) {
  console.error('Seeding failed:', err.message);
}

server.listen(config.port, () => {
  console.log(`\n  RYDO is running → http://localhost:${config.port}\n`);
});
