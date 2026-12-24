# RYDO — Unified Ride-Booking Platform

A full-stack ride-booking web app: riders propose a fare, nearby verified
drivers respond with offers (or counter-offers), and the rider picks who
they ride with. One account can be both a rider and a driver.

## Quick start

Requirements: **Node.js 18+** (nothing else — the database is a local
SQLite file, no server to install).

```bash
npm install
npm start
```

Then open **http://localhost:3000**. The database (`data/rydo.db`) and an
admin/demo account set are created automatically the first time the server
runs — there is nothing else to configure.

### Demo accounts (seeded automatically)

| Role        | Email                 | Password     |
|-------------|------------------------|--------------|
| Admin       | admin@rydo.app         | `Admin@123`  |
| Rider       | rider@rydo.app         | `Rider@123`  |
| Driver (car)| driver.car@rydo.app    | `Driver@123` |
| Driver (bike)| driver.bike@rydo.app  | `Driver@123` |
| Driver (rickshaw) | driver.rick@rydo.app | `Driver@123` |

The three demo drivers are already verified and placed around Islamabad, so
**Smart Driver Finder** has something to show immediately. You can also
register a brand-new account from the sign-up page.

To reset everything, stop the server and delete `data/rydo.db*`, then
`npm start` again.

## What's inside

- **Backend:** Node.js + Express + SQLite (Node built-in `node:sqlite`, nothing to compile). One route
  file per resource, synchronous queries, no ORM — easy to read and to
  change for a class assignment.
- **Frontend:** no build step. Plain HTML/CSS/JS, Leaflet for maps
  (OpenStreetMap, no API key needed), Three.js + GSAP/ScrollTrigger for the
  landing page's hero and scroll-driven motion, Chart.js for the admin
  dashboard, Socket.IO for live
  notifications and driver tracking, and Tesseract.js for best-effort,
  client-side CNIC OCR on the driver application form.
- **Auth:** JWT in `localStorage`, bcrypt-hashed passwords, OTP-gated
  signup, token-based password reset.

### Pages

| Page | What it's for |
|---|---|
| `/` | Marketing landing page with a live fare calculator |
| `/auth` | Login, sign-up, OTP verification, forgot/reset password |
| `/rider` | Book rides, negotiate fares, track trips, carpool, wallet, history, driver application |
| `/driver` | Go online, respond to requests, run a trip, see earnings |
| `/admin` | Analytics, driver verification, user & ride management, fare/traffic config, complaints |

### Runs fully offline (one exception)

Leaflet, Socket.IO, Chart.js, Three.js, and the fonts are all bundled in
`public/assets/vendor/` — none of them are loaded from a CDN, so the app
works even with no internet connection at all. The one thing that still
needs a live connection is the **map tile images** themselves (the actual
street-map pictures) and the **address search / "click the map" reverse
lookup**, both of which call OpenStreetMap's free services — there's no
practical way to bundle the entire world map into a zip file. Everything
else — booking, negotiation, tracking, payments, admin — works with no
network at all once the page has loaded.

### Demo-mode shortcuts (clearly labeled, not hidden)

This is a university project with no real SMS/email/payment provider, so a
few things are intentionally simulated rather than faked silently:

- **OTP codes and password-reset tokens** are returned directly in the API
  response and logged to the server console instead of being texted/emailed.
  The UI says "demo mode" wherever this happens.
- **Wallet top-ups** just add to a balance — there's no real payment
  gateway. Cash payments are tracked but money doesn't move through the app.
- **Road distance** is approximated as 1.3× the straight-line distance
  (there's no routing engine), and the map draws a straight dashed preview
  line rather than an actual road path. The fare math is real; the exact
  distance figure is an estimate.
- **Carpool matching** uses two explainable heuristics — pickup/drop
  proximity plus similar travel direction, and nearest-pickup-first
  sequencing — not a full route-optimization solver.
- **CNIC OCR** (Tesseract.js, runs in the browser) is best-effort. The
  library itself is bundled, but the OCR language/model data (a few MB) is
  fetched once on first use. If that fetch fails or it can't read a number
  from the photo, the applicant just types it in; it never blocks submission.
- **Driver live location** uses the browser's real GPS when available and
  permitted; otherwise it's simulated by interpolating between pickup and
  drop-off so live tracking still has something to show.

None of this is a placeholder standing in for a missing feature — every
button and form in the app is wired to a real, tested backend endpoint.

## Project structure

```
server/
  server.js            Express app, static files, Socket.IO wiring
  config.js             All tunables in one place
  db/                   schema.sql, seed.js, connection
  middleware/            auth (JWT), upload (multer), error handling
  utils/                 fare calculator, geo math, OTP, payments, carpool
  routes/                auth, users, drivers, rides, carpool, payments, admin, complaints
  sockets/               real-time notifications + live location relay
public/
  index.html, auth.html, rider.html, driver.html, admin.html
  assets/css/            design tokens, shared components, per-page styles
  assets/js/              shared helpers (api, auth, sockets, maps) + per-page logic
```

## Changing the fare rules

Base fare, per-km rate, waiting charge, minimum fare, and traffic
multipliers are stored in the database (`fare_config` / `traffic_levels`
tables), editable live from **Admin → Fare & traffic config** — no code
changes or restart needed.
