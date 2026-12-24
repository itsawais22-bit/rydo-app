const user = Auth.guard();

// The cached user object (from login/last page load) can be stale — e.g. an
// admin approves a driver application while the rider is already sitting on
// this page's cached state. Always re-check against the server before
// deciding whether to show the dashboard or the "not approved yet" screen.
async function bootstrap() {
  try {
    const { user: fresh } = await api.get('/auth/me');
    Object.assign(user, fresh);
    Auth.updateUser(user);
  } catch {
    // If this fails we still fall back to the cached value below rather
    // than blocking the page entirely.
  }

  if (!user.is_driver_enabled) {
    document.getElementById('not-approved-screen').style.display = 'flex';
    return;
  }
  document.getElementById('driver-shell').style.display = 'grid';
  init();
}

// See rider.js for the full explanation: this stops one broken feature
// (a blocked script, a map error) from disabling the whole page, logout
// button included.
function safeRun(label, fn) {
  try {
    return fn();
  } catch (err) {
    console.error(`[RYDO] "${label}" failed to start:`, err);
    toast(`Part of the page ("${label}") didn't load correctly. The rest of the app still works.`, { type: 'error', duration: 6000 });
  }
}

function init() {
  document.getElementById('logout-btn').addEventListener('click', () => Auth.logout());
  setupNav();

  safeRun('brand logo', () => {
    document.getElementById('side-brand').innerHTML = RydoLogo.lockup({ size: 30, wordClass: 'brand-word brand-word-dark' });
  });
  safeRun('avatar', renderTopbarAvatar);
  safeRun('live updates (socket)', connectRydoSocket);

  safeRun('rider-mode switch', () => {
    document.getElementById('switch-rider-mode').addEventListener('click', async () => {
      await api.post('/users/me/mode', { mode: 'rider' });
      location.href = '/rider';
    });
  });

  safeRun('notifications', setupNotifications);
  safeRun('online toggle + map', setupOnlineToggle);
  safeRun('active ride view', setupActiveRideView);
  safeRun('profile', setupProfileView);

  safeRun('live notification handling', () => {
    document.addEventListener('rydo:notification', (e) => {
      const relevant = ['rider_counter', 'offer_accepted', 'ride_cancelled'];
      if (relevant.includes(e.detail.type)) {
        loadActiveRide();
        if (document.querySelector('.app-view[data-view="home"]').classList.contains('active')) loadRequests();
      }
    });
  });

  safeRun('active ride (initial load)', loadActiveRide);
}

function renderTopbarAvatar() {
  const el = document.getElementById('topbar-avatar');
  el.textContent = Auth.initials(user.name);
  if (user.avatar_path) el.innerHTML = `<img src="${user.avatar_path}" alt="" />`;
}

// =====================================================================
// Navigation
// =====================================================================
const VIEW_TITLES = { home: 'Dashboard', active: 'Active ride', earnings: 'Earnings', history: 'Ride history', profile: 'Profile' };
function setupNav() {
  document.querySelectorAll('.side-link[data-view]').forEach((btn) => btn.addEventListener('click', () => {
    switchView(btn.dataset.view);
    document.getElementById('sidebar')?.classList.remove('open');
  }));
  requestAnimationFrame(updateSideIndicator);
  window.addEventListener('resize', updateSideIndicator);
  document.fonts?.ready?.then(updateSideIndicator);
}
function updateSideIndicator() {
  const indicator = document.getElementById('side-indicator');
  const active = document.querySelector('.side-link[data-view].active');
  if (!indicator || !active) return;
  indicator.style.opacity = '1';
  indicator.style.transform = `translateY(${active.offsetTop}px)`;
  indicator.style.height = `${active.offsetHeight}px`;
}
function switchView(name) {
  document.querySelectorAll('.app-view').forEach((v) => v.classList.toggle('active', v.dataset.view === name));
  document.querySelectorAll('.side-link[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  updateSideIndicator();
  document.getElementById('view-title').textContent = VIEW_TITLES[name];
  if (name === 'earnings') loadEarnings();
  if (name === 'history') loadHistory();
  if (name === 'profile') loadProfile();
  if (name === 'active') loadActiveRide();
  if (name === 'home' && driverMap) setTimeout(() => driverMap.invalidateSize(), 50);
}

function setupNotifications() {
  refreshNotifDot();
  document.getElementById('notif-btn').addEventListener('click', async (e) => {
    e.stopPropagation();
    const existing = document.querySelector('.notif-panel');
    if (existing) return existing.remove();
    const { notifications } = await api.get('/users/me/notifications');
    const panel = document.createElement('div');
    panel.className = 'notif-panel';
    panel.innerHTML = notifications.length
      ? notifications.map((n) => `<div class="notif-item"><h5>${n.title}</h5><p>${n.body}</p></div>`).join('')
      : `<div class="empty-state"><p>No notifications yet.</p></div>`;
    document.body.appendChild(panel);
    await api.post('/users/me/notifications/read-all');
    document.getElementById('notif-dot').classList.remove('show');
    document.addEventListener('click', function close(ev) {
      if (!panel.contains(ev.target)) { panel.remove(); document.removeEventListener('click', close); }
    });
  });
  document.addEventListener('rydo:notification', refreshNotifDot);
}
async function refreshNotifDot() {
  const { notifications } = await api.get('/users/me/notifications');
  document.getElementById('notif-dot').classList.toggle('show', notifications.some((n) => !n.is_read));
}

// =====================================================================
// ONLINE TOGGLE + INCOMING REQUESTS
// =====================================================================
let isOnline = false;
let geoWatchId = null;
let requestsPoll = null;
let driverMap, driverMarker;
let lastKnownPos = null;

function setupOnlineToggle() {
  driverMap = MapUtils.createMap('driver-map');

  api.get('/drivers/status/me').then(({ status }) => {
    if (status?.lat) {
      lastKnownPos = [status.lat, status.lng];
      driverMap.setView(lastKnownPos, 13);
      placeDriverMarker(lastKnownPos);
    }
  });

  document.getElementById('online-switch').addEventListener('click', () => {
    isOnline ? goOffline() : goOnline();
  });
}

function placeDriverMarker([lat, lng]) {
  if (driverMarker) driverMarker.setLatLng([lat, lng]);
  else driverMarker = L.marker([lat, lng], { icon: MapUtils.carIcon() }).addTo(driverMap);
}

function setOnlineUI(on) {
  document.getElementById('online-switch').classList.toggle('on', on);
  document.getElementById('online-label').textContent = on ? "You're online" : "You're offline";
  document.getElementById('online-sub').textContent = on ? 'Watching for nearby ride requests…' : 'Go online to start receiving ride requests.';
}

function goOnline() {
  isOnline = true;
  setOnlineUI(true);

  const start = (lat, lng) => {
    lastKnownPos = [lat, lng];
    placeDriverMarker(lastKnownPos);
    driverMap.panTo(lastKnownPos);
    api.post('/drivers/status', { online: true, lat, lng });
  };

  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (pos) => start(pos.coords.latitude, pos.coords.longitude),
      () => start(...(lastKnownPos || MapUtils.DEFAULT_CENTER))
    );
    geoWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        lastKnownPos = [pos.coords.latitude, pos.coords.longitude];
        placeDriverMarker(lastKnownPos);
        api.post('/drivers/status', { online: true, lat: pos.coords.latitude, lng: pos.coords.longitude });
      },
      () => {},
      { enableHighAccuracy: false, maximumAge: 15000 }
    );
  } else {
    start(...(lastKnownPos || MapUtils.DEFAULT_CENTER));
  }

  loadRequests();
  requestsPoll = setInterval(loadRequests, 5000);
}

function goOffline() {
  isOnline = false;
  setOnlineUI(false);
  api.post('/drivers/status', { online: false });
  clearInterval(requestsPoll);
  if (geoWatchId !== null) navigator.geolocation.clearWatch(geoWatchId);
  document.getElementById('requests-list').innerHTML = '';
}

async function loadRequests() {
  const { requests } = await api.get('/rides/requests/incoming');
  const el = document.getElementById('requests-list');
  el.innerHTML = requests.length
    ? requests.map((r) => `
      <div class="request-row" data-ride-id="${r.id}">
        <div class="list-row-main">
          <h4>${r.pickup_label.split(',')[0]} &rarr; ${r.drop_label.split(',')[0]}</h4>
          <p>${r.pickupDistanceKm} km away &middot; asking PKR ${r.rider_proposed_fare}</p>
        </div>
        <input type="number" placeholder="Your offer" value="${r.fare_estimate}" style="width:100px; padding:8px; border-radius:6px; border:1.5px solid var(--border);" />
        <button class="btn btn-accent btn-sm" data-send-offer>Offer</button>
      </div>`).join('')
    : `<div class="empty-state">${RydoArt.emptyRoad(90)}<p>No nearby requests right now.</p></div>`;

  el.querySelectorAll('[data-send-offer]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const row = btn.closest('.request-row');
      const amount = Number(row.querySelector('input').value);
      if (!amount) return toast('Enter an offer amount.', { type: 'error' });
      try {
        await api.post(`/rides/${row.dataset.rideId}/offers`, { amount, etaMin: 5 });
        toast('Offer sent to the rider.', { type: 'success' });
        row.remove();
      } catch (err) { toastError(err); }
    });
  });
}

// =====================================================================
// ACTIVE RIDE
// =====================================================================
let currentRide = null;
let locationStreamTimer = null;

function setupActiveRideView() {
  document.getElementById('active-ride-content').addEventListener('click', async (e) => {
    if (e.target.closest('[data-arrived]')) {
      await api.post(`/rides/${currentRide.id}/arrived`);
      loadActiveRide();
    }
    if (e.target.closest('[data-start]')) {
      const otp = document.getElementById('start-otp-input').value;
      try {
        await api.post(`/rides/${currentRide.id}/start`, { otp });
        toast('Ride started.', { type: 'success' });
        loadActiveRide();
      } catch (err) { toastError(err); }
    }
    if (e.target.closest('[data-complete]')) {
      try {
        await api.post(`/rides/${currentRide.id}/complete`);
        toast('Ride completed and payment settled.', { type: 'success' });
        stopLocationStream();
        loadActiveRide();
      } catch (err) { toastError(err); }
    }
  });
}

async function loadActiveRide() {
  try {
    const { ride } = await api.get('/rides/active?as=driver');
    currentRide = ride;
  } catch { currentRide = null; }
  document.getElementById('active-pill').style.display = currentRide ? 'inline-block' : 'none';
  if (document.querySelector('.app-view[data-view="active"]').classList.contains('active')) renderActiveRide();
}

async function renderActiveRide() {
  const el = document.getElementById('active-ride-content');
  if (!currentRide) {
    el.innerHTML = `<div class="empty-state card">${RydoArt.emptyRoad(100)}<p>No active ride. Go online and accept an offer to get started.</p></div>`;
    stopLocationStream();
    return;
  }
  const { ride, rider } = await api.get(`/rides/${currentRide.id}`);
  currentRide = ride;

  let actionHtml = '';
  if (ride.status === 'accepted') {
    actionHtml = `<button class="btn btn-primary btn-block btn-lg" data-arrived>I've arrived at pickup</button>`;
  } else if (ride.status === 'driver_arrived') {
    actionHtml = `
      <div class="field"><label>Enter the rider's start code</label><input id="start-otp-input" maxlength="6" placeholder="6-digit code" /></div>
      <button class="btn btn-primary btn-block btn-lg" data-start>Start ride</button>`;
  } else if (ride.status === 'in_progress') {
    actionHtml = `<button class="btn btn-accent btn-block btn-lg" data-complete>Complete ride</button>`;
    startLocationStream(ride);
  }

  el.innerHTML = `
    <div class="card" style="max-width:480px;">
      <div style="display:flex; align-items:center; gap:var(--sp-3); margin-bottom:var(--sp-4);">
        <div class="avatar">${Auth.initials(rider?.name)}</div>
        <div><h4 style="font-family:var(--font-display);">${rider?.name}</h4><p class="muted" style="font-size:var(--fs-xs);">${rider?.phone || ''}</p></div>
      </div>
      <p class="muted" style="margin-bottom: 6px;">Pickup</p><p style="margin-bottom: var(--sp-3);">${ride.pickup_label}</p>
      <p class="muted" style="margin-bottom: 6px;">Destination</p><p style="margin-bottom: var(--sp-4);">${ride.drop_label}</p>
      <div class="fare-total" style="border-top:none; padding-top:0; margin-bottom:var(--sp-4);"><span>Agreed fare</span><span>PKR ${ride.final_fare}</span></div>
      ${actionHtml}
    </div>`;
}

function startLocationStream(ride) {
  if (locationStreamTimer) return;
  const socket = window.rydoSocket;
  const startedAt = new Date(ride.started_at).getTime();
  const estMs = ride.est_duration_min * 60 * 1000;

  locationStreamTimer = setInterval(() => {
    let lat, lng;
    if (navigator.geolocation && lastKnownPos) {
      [lat, lng] = lastKnownPos; // real position, kept current by the watchPosition callback
    } else {
      const t = Math.min(1, (Date.now() - startedAt) / estMs);
      lat = ride.pickup_lat + (ride.drop_lat - ride.pickup_lat) * t;
      lng = ride.pickup_lng + (ride.drop_lng - ride.pickup_lng) * t;
    }
    socket?.emit('driver:location', { rideId: ride.id, lat, lng, heading: 0 });
  }, 2500);
}
function stopLocationStream() {
  clearInterval(locationStreamTimer);
  locationStreamTimer = null;
}

// =====================================================================
// EARNINGS
// =====================================================================
async function loadEarnings() {
  const { total, completedRides, transactions } = await api.get('/payments/earnings');
  document.getElementById('earn-total').textContent = `PKR ${Number(total || 0).toFixed(0)}`;
  document.getElementById('earn-rides').textContent = completedRides;
  document.getElementById('earn-rating').textContent = user.rating_count ? Number(user.rating_avg || 5).toFixed(1) : '—';
  document.getElementById('earnings-list').innerHTML = transactions.length
    ? transactions.map((t) => `<div class="list-row">
        <div class="list-row-main"><h4>${t.note}</h4><p>${new Date(t.created_at).toLocaleString()}</p></div>
        <strong style="color:var(--success);">+PKR ${Number(t.amount || 0).toFixed(0)}</strong>
      </div>`).join('')
    : `<div class="empty-state">${RydoArt.emptyRoad(90)}<p>No earnings yet — accept your first ride request!</p></div>`;
}

// =====================================================================
// HISTORY
// =====================================================================
async function loadHistory() {
  const { rides } = await api.get('/rides/mine?as=driver');
  document.getElementById('history-list').innerHTML = rides.length
    ? rides.map((r) => `<div class="list-row">
        <div class="list-row-main"><h4>${r.pickup_label.split(',')[0]} &rarr; ${r.drop_label.split(',')[0]}</h4><p>${new Date(r.requested_at).toLocaleString()}</p></div>
        <span class="badge ${r.status === 'completed' ? 'badge-success' : r.status === 'cancelled' ? 'badge-danger' : 'badge-info'}">${r.status.replace('_', ' ')}</span>
        <strong style="width:90px; text-align:right;">${r.final_fare ? `PKR ${r.final_fare}` : '—'}</strong>
      </div>`).join('')
    : `<div class="empty-state">${RydoArt.emptyRoad(90)}<p>No rides yet.</p></div>`;
}

// =====================================================================
// PROFILE
// =====================================================================
function setupProfileView() {
  document.getElementById('avatar-btn').addEventListener('click', () => document.getElementById('avatar-file').click());
  document.getElementById('avatar-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('avatar', file);
    const { avatarPath } = await api.postForm('/users/me/avatar', fd);
    user.avatar_path = avatarPath;
    Auth.updateUser(user);
    renderTopbarAvatar();
    loadProfile();
  });
  document.getElementById('profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const { user: updated } = await api.patch('/users/me', { name: fd.get('name'), phone: fd.get('phone') });
    Auth.updateUser(updated);
    Object.assign(user, updated);
    renderTopbarAvatar();
    toast('Profile updated.', { type: 'success' });
  });
}
function loadProfile() {
  document.getElementById('profile-name').value = user.name;
  document.getElementById('profile-phone').value = user.phone;
  document.getElementById('profile-email').value = user.email;
  document.getElementById('profile-avatar').innerHTML = user.avatar_path ? `<img src="${user.avatar_path}" alt="" />` : Auth.initials(user.name);
}

// See rider.js for why this is triggered down here rather than at the top.
if (user) bootstrap();
