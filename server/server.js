const http = require('http');
const path = require('path');
const express = require('express');
const { Server } = require('socket.io');

const config = require('./config');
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

app.get('/api/health', (req, res) => res.json({ ok: true, name: 'RYDO API', db: 'neon-postgres' }));

['rider', 'driver', 'admin', 'auth', 'faq'].forEach((page) => {
  app.get(`/${page}`, (req, res) => res.sendFile(path.join(config.publicDir, `${page}.html`)));
});

app.use('/api', notFound);
app.use(errorMiddleware);

if (require.main === module) {
  seed()
    .catch((err) => console.error('Seeding failed:', err.message))
    .finally(() => {
      server.listen(config.port, () => {
        console.log(`\n  RYDO is running → http://localhost:${config.port}\n`);
      });
    });
}

module.exports = app;
