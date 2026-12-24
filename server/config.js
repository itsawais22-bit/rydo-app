// Central place for every tunable value. Nothing below needs touching to
// run the project locally — override any of it with a .env file instead.
require('dotenv').config();
const path = require('path');

const ROOT = path.join(__dirname, '..');

module.exports = {
  port: process.env.PORT || 3000,
  jwtSecret: process.env.JWT_SECRET || 'rydo-dev-secret-change-me',
  jwtExpiresIn: '7d',
  dbPath: process.env.VERCEL ? path.join('/tmp', 'rydo.db') : path.join(ROOT, 'data', 'rydo.db'),
  uploadsDir: process.env.VERCEL ? path.join('/tmp', 'uploads') : path.join(ROOT, 'uploads'),
  publicDir: path.join(ROOT, 'public'),
  // Demo-mode OTP/reset codes are returned in the API response and logged to
  // the server console instead of being sent by SMS/email, since this is a
  // university project with no SMS/email provider wired up.
  demoCommsMode: true,
  otpExpiryMinutes: 10,
  resetExpiryMinutes: 30,
  platformCommissionPercent: 10,
  // Riders see drivers within this radius when searching (kilometres).
  driverSearchRadiusKm: 6,
  // Threshold used by the carpool matcher to decide two trips are "on the
  // same route" (kilometres of pickup/drop separation).
  carpoolMatchRadiusKm: 2.5,
};
