const user = Auth.guard();

// Runs fn immediately; if it throws, that ONE feature is logged and skipped
// instead of taking the rest of the page down with it. Every init step below
// goes through this — a bug or a blocked script in one widget (the map, the
// socket connection, OCR) must never be able to disable logout or navigation.
function safeRun(label, fn) {
  try {
    return fn();
  } catch (err) {
    console.error(`[RYDO] "${label}" failed to start:`, err);
    toast(`Part of the page ("${label}") didn't load correctly. The rest of the app still works.`, { type: 'error', duration: 6000 });
  }
}

function init() {
  // Non-negotiable, always-on controls go first and never behind a try/catch
  // that could be skipped — if these two lines run, the page is never "dead".
  document.getElementById('logout-btn').addEventListener('click', () => Auth.logout());
  setupNav();

  safeRun('brand logo', () => {
    document.getElementById('side-brand').innerHTML = RydoLogo.lockup({ size: 30, wordClass: 'brand-word brand-word-dark' });
  });
  safeRun('avatar', renderTopbarAvatar);
  safeRun('live updates (socket)', connectRydoSocket);

  safeRun('driver-mode switch', () => {
    syncDriverModeButton();
    const btn = document.getElementById('switch-driver-mode');
    btn.addEventListener('click', async () => {
      try {
        const { user: fresh } = await api.get('/auth/me');
        Object.assign(user, fresh);
        Auth.updateUser(user);
        if (!user.is_driver_enabled) return toast('Apply for Driver Mode and get approved first.', { type: 'info' });
        await api.post('/users/me/mode', { mode: 'driver' });
        location.href = '/driver';
      } catch (err) { toastError(err); }
    });
  });

  safeRun('notifications', setupNotifications);
  safeRun('booking form', setupBookView);
  safeRun('active ride view', setupActiveRideView);
  safeRun('carpool view', setupCarpoolView);
  safeRun('ride history', setupHistoryView);
  safeRun('wallet', setupWalletView);
  safeRun('driver application', setupApplyView);
  safeRun('profile', setupProfileView);
  safeRun('rating dialog', setupRateModal);

  safeRun('live notification handling', () => {
    document.addEventListener('rydo:notification', (e) => {
      const relevant = ['new_offer', 'rider_counter', 'offer_accepted', 'driver_arrived', 'ride_started', 'ride_completed', 'ride_cancelled', 'carpool_matched'];
      if (relevant.includes(e.detail.type)) {
        loadActiveRide();
        if (e.detail.type === 'ride_completed') pendingRatingRideId = e.detail.data?.rideId || pendingRatingRideId;
      }
    });
    window.rydoSocket?.on?.('ride:driver_location', ({ rideId, lat, lng }) => {
      if (currentRide?.id === rideId && activeMapDriverMarker) {
        MapUtils.animateMarkerTo(activeMapDriverMarker, [lat, lng]);
      }
    });
  });

  safeRun('active ride (initial load)', loadActiveRide);

  safeRun('deep link handling', () => {
    const params = new URLSearchParams(location.search);
    if (params.get('apply') === 'driver') switchView('apply');
  });
}

function renderTopbarAvatar() {
  const el = document.getElementById('topbar-avatar');
  el.textContent = Auth.initials(user.name);
  if (user.avatar_path) el.innerHTML = `<img src="${user.avatar_path}" alt="" />`;
}

// =====================================================================
// Navigation
// =====================================================================
function setupNav() {
  document.querySelectorAll('.side-link[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchView(btn.dataset.view);
      document.getElementById('sidebar')?.classList.remove('open');
    });
  });
  requestAnimationFrame(updateSideIndicator);
  window.addEventListener('resize', updateSideIndicator);
  document.fonts?.ready?.then(updateSideIndicator);
}

const VIEW_TITLES = {
  book: 'Book a ride', active: 'Active ride', carpool: 'Carpool', history: 'Ride history',
  wallet: 'Wallet', apply: 'Become a driver', profile: 'Profile',
};

function syncDriverModeButton() {
  const btn = document.getElementById('switch-driver-mode');
  if (btn) btn.style.opacity = user.is_driver_enabled ? '1' : '0.4';
}

// Slides the glow behind whichever nav button is active instead of just
// flipping a background color — one continuous motion between sections.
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
  document.getElementById('view-title').textContent = VIEW_TITLES[name] || 'RYDO';
  if (name === 'history') loadHistory();
  if (name === 'wallet') loadWallet();
  if (name === 'apply') loadApplyView();
  if (name === 'profile') loadProfile();
  if (name === 'carpool') loadCarpoolView();
  if (name === 'active') loadActiveRide();
}

// =====================================================================
// Notifications
// =====================================================================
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
  try {
    const { notifications } = await api.get('/users/me/notifications');
    document.getElementById('notif-dot').classList.toggle('show', notifications.some((n) => !n.is_read));
  } catch { /* ignore */ }
}

// =====================================================================
// BOOK A RIDE
// =====================================================================
let bookMap, pickupMarker, dropMarker, routeLine;
let pickup = null, drop = null;
let selectedVehicle = 'rickshaw', selectedPayment = 'cash', lastFare = null;

function setupBookView() {
  bookMap = MapUtils.createMap('book-map');
  navigator.geolocation?.getCurrentPosition(
    (pos) => bookMap.setView([pos.coords.latitude, pos.coords.longitude], 14),
    () => {}
  );

  bookMap.on('click', async (e) => {
    const { lat, lng } = e.latlng;
    if (!pickup) {
      pickup = { lat, lng, label: 'Locating…' };
      placeMarker('pickup', lat, lng);
      document.getElementById('pickup-input').value = 'Locating…';
      pickup.label = await MapUtils.reverseGeocode(lat, lng);
      document.getElementById('pickup-input').value = pickup.label;
    } else if (!drop) {
      drop = { lat, lng, label: 'Locating…' };
      placeMarker('drop', lat, lng);
      document.getElementById('drop-input').value = 'Locating…';
      drop.label = await MapUtils.reverseGeocode(lat, lng);
      document.getElementById('drop-input').value = drop.label;
    } else {
      clearRoute();
      pickup = { lat, lng, label: 'Locating…' };
      placeMarker('pickup', lat, lng);
      document.getElementById('pickup-input').value = 'Locating…';
      document.getElementById('drop-input').value = '';
      drop = null;
      pickup.label = await MapUtils.reverseGeocode(lat, lng);
      document.getElementById('pickup-input').value = pickup.label;
    }
    recalcFare();
  });

  setupAddressSearch('pickup-input', 'pickup-suggest', (place) => {
    pickup = place;
    placeMarker('pickup', place.lat, place.lng);
    recalcFare();
  });
  setupAddressSearch('drop-input', 'drop-suggest', (place) => {
    drop = place;
    placeMarker('drop', place.lat, place.lng);
    recalcFare();
  });

  document.querySelectorAll('#book-vehicle-pick button').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#book-vehicle-pick button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      selectedVehicle = btn.dataset.vehicle;
      document.getElementById('carpool-row').style.opacity = selectedVehicle === 'car' ? '1' : '0.4';
      if (selectedVehicle !== 'car') document.getElementById('book-carpool').checked = false;
      document.getElementById('book-carpool').disabled = selectedVehicle !== 'car';
      recalcFare();
    });
  });
  document.querySelectorAll('[data-payment]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-payment]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      selectedPayment = btn.dataset.payment;
    });
  });
  document.getElementById('book-traffic').addEventListener('change', recalcFare);
  document.getElementById('book-submit').addEventListener('click', submitBooking);
}

function placeMarker(which, lat, lng) {
  const icon = MapUtils.pinIcon(which === 'pickup' ? '#2f6fed' : '#2fe6d6');
  if (which === 'pickup') {
    if (pickupMarker) pickupMarker.setLatLng([lat, lng]);
    else pickupMarker = L.marker([lat, lng], { icon }).addTo(bookMap);
  } else {
    if (dropMarker) dropMarker.setLatLng([lat, lng]);
    else dropMarker = L.marker([lat, lng], { icon }).addTo(bookMap);
  }
  bookMap.panTo([lat, lng]);
}

function clearRoute() {
  if (pickupMarker) { bookMap.removeLayer(pickupMarker); pickupMarker = null; }
  if (dropMarker) { bookMap.removeLayer(dropMarker); dropMarker = null; }
  if (routeLine) { bookMap.removeLayer(routeLine); routeLine = null; }
}

let searchDebounce;
function setupAddressSearch(inputId, suggestId, onPick) {
  const input = document.getElementById(inputId);
  const suggestEl = document.getElementById(suggestId);
  input.addEventListener('input', () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(async () => {
      const results = await MapUtils.searchAddress(input.value);
      suggestEl.innerHTML = results
        .map((r, i) => `<div class="address-suggest-item" data-i="${i}">${r.label}</div>`)
        .join('');
      suggestEl._results = results;
    }, 350);
  });
  suggestEl.addEventListener('click', (e) => {
    const item = e.target.closest('.address-suggest-item');
    if (!item) return;
    const place = suggestEl._results[Number(item.dataset.i)];
    input.value = place.label;
    suggestEl.innerHTML = '';
    onPick(place);
  });
  document.addEventListener('click', (e) => {
    if (e.target !== input) suggestEl.innerHTML = '';
  });
}

async function recalcFare() {
  const btn = document.getElementById('book-submit');
  if (!pickup || !drop) {
    btn.disabled = true;
    btn.textContent = 'Set a pickup and destination first';
    return;
  }
  if (routeLine) bookMap.removeLayer(routeLine);
  routeLine = MapUtils.drawRouteLine(bookMap, [pickup.lat, pickup.lng], [drop.lat, drop.lng]);
  bookMap.fitBounds(routeLine.getBounds(), { padding: [40, 40] });

  const trafficLevel = document.getElementById('book-traffic').value;
  try {
    const { distanceKm, durationMin, fare } = await api.post('/rides/estimate', {
      pickup, drop, vehicleType: selectedVehicle, trafficLevel,
    });
    lastFare = fare;
    document.getElementById('book-fare-breakdown').innerHTML = `
      <p class="field-hint" style="margin-bottom:8px;">${distanceKm} km &middot; about ${durationMin} min</p>
      ${fare.breakdown.map((l) => `<div class="fare-line"><span>${l.label}</span><span>PKR ${l.amount.toFixed(0)}</span></div>`).join('')}
      <div class="fare-total"><span>Estimated total</span><span>PKR ${fare.total.toFixed(0)}</span></div>
    `;
    document.getElementById('book-proposed-fare').placeholder = `Defaults to PKR ${fare.total.toFixed(0)}`;
    btn.disabled = false;
    btn.textContent = `Request ride — from PKR ${fare.total.toFixed(0)}`;
  } catch (err) {
    toastError(err);
  }
}

async function submitBooking() {
  if (!pickup || !drop || !lastFare) return;
  const proposedFare = Number(document.getElementById('book-proposed-fare').value) || lastFare.total;
  const btn = document.getElementById('book-submit');
  btn.disabled = true;
  btn.textContent = 'Requesting…';
  try {
    await api.post('/rides', {
      pickup, drop, vehicleType: selectedVehicle, proposedFare,
      paymentMethod: selectedPayment, trafficLevel: document.getElementById('book-traffic').value,
      carpoolEnabled: document.getElementById('book-carpool').checked,
    });
    toast('Your ride request is live. Nearby drivers can now make offers.', { type: 'success' });
    resetBookForm();
    switchView('active');
  } catch (err) {
    toastError(err);
    btn.disabled = false;
    recalcFare();
  }
}

function resetBookForm() {
  clearRoute();
  pickup = null; drop = null; lastFare = null;
  document.getElementById('pickup-input').value = '';
  document.getElementById('drop-input').value = '';
  document.getElementById('book-proposed-fare').value = '';
  document.getElementById('book-fare-breakdown').innerHTML = '<p class="muted">Pick a pickup and destination to see your fare.</p>';
}

// =====================================================================
// ACTIVE RIDE
// =====================================================================
let currentRide = null;
let offersPoll = null;
let activeMap, activeMapDriverMarker;
let pendingRatingRideId = null;

function setupActiveRideView() {
  // Delegated events for dynamically rendered offer rows / buttons
  document.getElementById('active-ride-content').addEventListener('click', async (e) => {
    const acceptBtn = e.target.closest('[data-accept-offer]');
    const counterBtn = e.target.closest('[data-counter-send]');
    const cancelBtn = e.target.closest('[data-cancel-ride]');

    if (acceptBtn) {
      await api.post(`/rides/${currentRide.id}/accept-offer`, { offerId: Number(acceptBtn.dataset.acceptOffer) });
      toast('Ride confirmed!', { type: 'success' });
      loadActiveRide();
    }
    if (counterBtn) {
      const row = counterBtn.closest('[data-driver-id]');
      const amount = Number(row.querySelector('input').value);
      if (!amount) return toast('Enter a counter-offer amount.', { type: 'error' });
      await api.post(`/rides/${currentRide.id}/counter`, { driverId: Number(row.dataset.driverId), amount });
      toast('Counter-offer sent.', { type: 'success' });
    }
    if (cancelBtn) {
      if (!confirm('Cancel this ride?')) return;
      await api.post(`/rides/${currentRide.id}/cancel`, { reason: 'Cancelled by rider' });
      toast('Ride cancelled.', { type: 'info' });
      loadActiveRide();
    }
  });
}

async function loadActiveRide() {
  try {
    const { ride } = await api.get('/rides/active?as=rider');
    currentRide = ride;
  } catch {
    currentRide = null;
  }
  document.getElementById('active-pill').style.display = currentRide ? 'inline-block' : 'none';
  document.getElementById('carpool-link').style.display = currentRide?.carpool_group_id ? 'flex' : 'none';
  updateSideIndicator();
  if (document.querySelector('.app-view[data-view="active"]').classList.contains('active')) renderActiveRide();

  clearInterval(offersPoll);
  if (currentRide && ['requested', 'negotiating'].includes(currentRide.status)) {
    offersPoll = setInterval(renderActiveRide, 4000);
  }
}

async function renderActiveRide() {
  const el = document.getElementById('active-ride-content');
  if (!currentRide) {
    el.innerHTML = `<div class="empty-state card">
      ${RydoArt.emptyRoad(100)}
      <p>No active ride right now.</p>
      <button class="btn btn-primary" style="margin-top:12px;" onclick="switchView('book')">Book a ride</button>
    </div>`;
    return;
  }

  const { ride, offers, driver } = await api.get(`/rides/${currentRide.id}`);
  currentRide = ride;

  if (['requested', 'negotiating'].includes(ride.status)) {
    el.innerHTML = `
      <div class="grid-2">
        <div class="card">
          <h3>${ride.pickup_label.split(',')[0]} &rarr; ${ride.drop_label.split(',')[0]}</h3>
          <p class="muted" style="margin-bottom:var(--sp-4);">${ride.vehicle_type} &middot; your offer PKR ${ride.rider_proposed_fare}</p>
          <div class="empty-state" id="offers-empty" style="padding: var(--sp-5) 0; display:${offers.filter((o) => o.status === 'pending').length ? 'none' : 'block'};">
            <p>Waiting for driver offers… this updates automatically.</p>
          </div>
          <div id="offers-list">
            ${offers.filter((o) => o.status === 'pending').map(renderOfferRow).join('')}
          </div>
          <button class="btn btn-ghost btn-block" style="margin-top:var(--sp-4);" data-cancel-ride>Cancel ride</button>
        </div>
        <div class="card"><div class="map-box"><div id="active-map-mini" style="height:280px;"></div></div></div>
      </div>`;
    initActiveMiniMap(ride);
  } else if (['accepted', 'driver_arrived', 'in_progress'].includes(ride.status)) {
    el.innerHTML = `
      <div class="grid-2">
        <div class="card">
          ${statusTrack(ride.status)}
          <div style="display:flex; align-items:center; gap:var(--sp-3); margin: var(--sp-4) 0; padding: var(--sp-4); background:var(--surface-sunken); border-radius: var(--radius-md);">
            <div class="avatar">${Auth.initials(driver?.name)}</div>
            <div style="flex:1;">
              <h4 style="font-family:var(--font-display);">${driver?.name || 'Driver'}</h4>
              <p class="muted" style="font-size:var(--fs-xs);">${'★'.repeat(Math.round(Number(driver?.rating_avg || 5)))} ${Number(driver?.rating_avg || 5).toFixed(1)} &middot; ${ride.vehicle_type}</p>
            </div>
          </div>
          ${ride.status !== 'in_progress' ? `
            <div style="text-align:center; padding: var(--sp-4); border: 1.5px dashed var(--border); border-radius: var(--radius-md); margin-bottom: var(--sp-4);">
              <p class="field-hint" style="margin-bottom:6px;">Share this code to start the ride</p>
              <p style="font-family:var(--font-display); font-size: var(--fs-2xl); font-weight:700; letter-spacing: 4px;">${ride.start_otp}</p>
            </div>` : `<p class="muted" style="margin-bottom:var(--sp-4);">Ride in progress — fare: PKR ${ride.final_fare}</p>`}
          <button class="btn btn-ghost btn-block" data-cancel-ride>Cancel ride</button>
        </div>
        <div class="card"><div class="map-box"><div id="active-map-mini" style="height:320px;"></div></div></div>
      </div>`;
    initActiveMiniMap(ride, true);
  } else if (ride.status === 'completed') {
    el.innerHTML = `
      <div class="card" style="max-width:460px;">
        <h3 style="margin-bottom:8px;">Trip complete</h3>
        <p class="muted" style="margin-bottom:var(--sp-4);">${ride.pickup_label.split(',')[0]} &rarr; ${ride.drop_label.split(',')[0]}</p>
        <div class="fare-total" style="border-top:none; padding-top:0;"><span>Total fare</span><span>PKR ${ride.final_fare}</span></div>
        <button class="btn btn-primary btn-block" style="margin-top:var(--sp-4);" onclick="openRateModal(${ride.id})">Rate this ride</button>
        <button class="btn btn-ghost btn-block" style="margin-top:8px;" onclick="dismissCompletedRide()">Done</button>
      </div>`;
  }
}

function dismissCompletedRide() {
  currentRide = null;
  loadActiveRide();
  switchView('book');
}

function renderOfferRow(o) {
  return `<div class="offer-row" data-driver-id="${o.driver_id}">
    <div class="avatar avatar-sm">${Auth.initials(o.driver_name)}</div>
    <div class="list-row-main">
      <h4>${o.driver_name}</h4>
      <p>${'★'.repeat(Math.round(Number(o.rating_avg || 5)))} ${Number(o.rating_avg || 5).toFixed(1)} ${o.eta_min ? `&middot; ETA ${o.eta_min}m` : ''}</p>
    </div>
    <div class="offer-amount">PKR ${o.amount}</div>
    <button class="btn btn-accent btn-sm" data-accept-offer="${o.id}">Accept</button>
    <div style="display:flex; gap:4px;">
      <input type="number" placeholder="Counter" style="width:76px; padding:6px; border-radius:6px; border:1.5px solid var(--border);" />
      <button class="btn btn-ghost btn-sm" data-counter-send>Send</button>
    </div>
  </div>`;
}

function statusTrack(status) {
  const steps = [
    { key: 'accepted', label: 'Confirmed' },
    { key: 'driver_arrived', label: 'Driver arriving' },
    { key: 'in_progress', label: 'On trip' },
    { key: 'completed', label: 'Done' },
  ];
  const order = ['accepted', 'driver_arrived', 'in_progress', 'completed'];
  const currentIdx = order.indexOf(status);
  // Fill stops at the *center* of the current step's dot, not past it —
  // steps.length - 1 segments between steps.length dots.
  const fillPercent = (currentIdx / (steps.length - 1)) * 100;
  return `<div class="ride-status-track">
    <div class="ride-status-track-rail"></div>
    <div class="ride-status-track-fill" style="width:${fillPercent}%;"></div>
    ${steps
      .map((s, i) => `<div class="ride-status-step ${i < currentIdx ? 'done' : ''} ${i === currentIdx ? 'current' : ''}">
        <div class="dot"></div><span>${s.label}</span>
      </div>`)
      .join('')}
  </div>`;
}

function initActiveMiniMap(ride, showDriver = false) {
  const el = document.getElementById('active-map-mini');
  if (!el) return;
  activeMap = MapUtils.createMap('active-map-mini', [ride.pickup_lat, ride.pickup_lng], 13);
  L.marker([ride.pickup_lat, ride.pickup_lng], { icon: MapUtils.pinIcon('#2f6fed') }).addTo(activeMap);
  L.marker([ride.drop_lat, ride.drop_lng], { icon: MapUtils.pinIcon('#2fe6d6') }).addTo(activeMap);
  const line = MapUtils.drawRouteLine(activeMap, [ride.pickup_lat, ride.pickup_lng], [ride.drop_lat, ride.drop_lng]);
  activeMap.fitBounds(line.getBounds(), { padding: [30, 30] });
  if (showDriver) {
    activeMapDriverMarker = L.marker([ride.pickup_lat, ride.pickup_lng], { icon: MapUtils.carIcon() }).addTo(activeMap);
  }
}

// =====================================================================
// CARPOOL
// =====================================================================
function setupCarpoolView() {}
async function loadCarpoolView() {
  const el = document.getElementById('carpool-content');
  if (!currentRide?.carpool_group_id) {
    el.innerHTML = `<div class="empty-state">${RydoArt.emptyRoad(90)}<p>You're not in a carpool right now. Enable carpooling on your next car booking to split the fare.</p></div>`;
    return;
  }
  const { passengers } = await api.get(`/carpool/${currentRide.carpool_group_id}`);
  el.innerHTML = `<h3 style="margin-bottom:var(--sp-4);">Shared trip</h3>` + passengers
    .map((p) => `<div class="list-row">
      <div class="avatar avatar-sm">${Auth.initials(p.rider_name)}</div>
      <div class="list-row-main"><h4>${p.rider_name}${p.rider_id === user.id ? ' (you)' : ''}</h4><p>Pickup #${p.pickup_sequence} &middot; ${p.pickup_label.split(',')[0]} &rarr; ${p.drop_label.split(',')[0]}</p></div>
      <span class="badge badge-info">${p.status.replace('_', ' ')}</span>
    </div>`)
    .join('');
}

// =====================================================================
// HISTORY
// =====================================================================
function setupHistoryView() {}
async function loadHistory() {
  const { rides } = await api.get('/rides/mine?as=rider');
  const el = document.getElementById('history-list');
  el.innerHTML = rides.length
    ? rides.map((r) => `<div class="list-row">
        <div class="list-row-main">
          <h4>${r.pickup_label.split(',')[0]} &rarr; ${r.drop_label.split(',')[0]}</h4>
          <p>${new Date(r.requested_at).toLocaleString()} &middot; ${r.vehicle_type}</p>
        </div>
        <span class="badge ${r.status === 'completed' ? 'badge-success' : r.status === 'cancelled' ? 'badge-danger' : 'badge-info'}">${r.status.replace('_', ' ')}</span>
        <strong style="width:90px; text-align:right;">${r.final_fare ? `PKR ${r.final_fare}` : '—'}</strong>
      </div>`).join('')
    : `<div class="empty-state">${RydoArt.emptyRoad(90)}<p>No rides yet. Your first trip will show up here.</p></div>`;
}

// =====================================================================
// WALLET
// =====================================================================
function setupWalletView() {
  document.getElementById('topup-btn').addEventListener('click', async () => {
    const amount = Number(document.getElementById('topup-amount').value);
    if (!amount || amount <= 0) return toast('Enter a valid amount.', { type: 'error' });
    try {
      await api.post('/users/me/wallet/topup', { amount });
      document.getElementById('topup-amount').value = '';
      toast(`PKR ${amount} added to your wallet.`, { type: 'success' });
      loadWallet();
    } catch (err) { toastError(err); }
  });
}
async function loadWallet() {
  const { balance, transactions } = await api.get('/users/me/wallet');
  document.getElementById('wallet-balance').textContent = `PKR ${Number(balance || 0).toFixed(0)}`;
  document.getElementById('wallet-transactions').innerHTML = transactions.length
    ? transactions.map((t) => `<div class="list-row">
        <div class="list-row-main"><h4>${t.note || t.type}</h4><p>${new Date(t.created_at).toLocaleString()}</p></div>
        <strong style="color:${Number(t.amount) < 0 ? 'var(--danger)' : 'var(--success)'};">${Number(t.amount) < 0 ? '-' : '+'}PKR ${Math.abs(Number(t.amount)).toFixed(0)}</strong>
      </div>`).join('')
    : `<div class="empty-state">${RydoArt.emptyRoad(80)}<p>No transactions yet.</p></div>`;
}

// =====================================================================
// BECOME A DRIVER
// =====================================================================
function setupApplyView() {}
async function loadApplyView() {
  const el = document.getElementById('apply-content');
  const [{ application }, { user: fresh }] = await Promise.all([
    api.get('/drivers/application/me'),
    api.get('/auth/me'),
  ]);
  // The cached user object can be stale (an admin may have just approved
  // this application in a different session) — refresh it from the server
  // every time this view loads, and judge approval by the application's own
  // fresh status rather than trusting the old cached flag.
  Object.assign(user, fresh);
  Auth.updateUser(user);
  syncDriverModeButton();

  if (application?.status === 'approved' || user.is_driver_enabled) {
    el.innerHTML = `<div class="empty-state"><span class="badge badge-success" style="margin-bottom:10px;">Verified driver</span>
      <p>You're approved to drive. Switch to Driver Mode from the sidebar to go online.</p></div>`;
    return;
  }
  if (application?.status === 'pending') {
    el.innerHTML = `<div class="empty-state"><span class="badge badge-warning" style="margin-bottom:10px;">Pending review</span>
      <p>Your driver application for a ${application.vehicle_type} (${application.vehicle_plate}) is awaiting admin approval.</p></div>`;
    return;
  }
  if (application?.status === 'rejected') {
    el.innerHTML = `<div class="field-error" style="margin-bottom:var(--sp-4);">Your previous application was rejected: ${application.rejection_reason || 'documents could not be verified.'} You can apply again below.</div>` + applyFormHtml();
  } else {
    el.innerHTML = applyFormHtml();
  }
  bindApplyForm();
}

function applyFormHtml() {
  return `
    <h3 style="margin-bottom:6px;">Driver upgrade request</h3>
    <p class="muted" style="margin-bottom:var(--sp-5);">Your account stays the same — once approved, switch into Driver Mode any time.</p>
    <form id="apply-form">
      <div class="field"><label>Vehicle type</label>
        <select name="vehicleType" required>
          <option value="bike">Bike</option><option value="rickshaw">Rickshaw</option><option value="car">Car</option>
        </select>
      </div>
      <div class="field"><label>Vehicle make</label><input name="vehicleMake" placeholder="e.g. Honda" required /></div>
      <div class="field"><label>Vehicle model</label><input name="vehicleModel" placeholder="e.g. CD 70" required /></div>
      <div class="field"><label>Number plate</label><input name="vehiclePlate" placeholder="e.g. ICT-1234" required /></div>

      <div class="field"><label>CNIC number</label><input name="cnicNumber" id="cnic-number-input" placeholder="00000-0000000-0" /></div>
      <div class="field">
        <label>CNIC photo (front)</label>
        <div class="doc-drop" id="cnic-drop">Click to upload — JPG, PNG, or PDF<input type="file" name="cnicDoc" id="cnicDoc" accept="image/*,.pdf" style="display:none;" required /></div>
        <p class="field-hint" id="ocr-status"></p>
      </div>
      <div class="field"><label>License number</label><input name="licenseNumber" placeholder="LIC-000000" /></div>
      <div class="field">
        <label>Driving license photo</label>
        <div class="doc-drop" id="licenseDrop">Click to upload<input type="file" name="licenseDoc" id="licenseDoc" accept="image/*,.pdf" style="display:none;" required /></div>
      </div>
      <div class="field">
        <label>Vehicle registration document</label>
        <div class="doc-drop" id="vehicleDrop">Click to upload<input type="file" name="vehicleDoc" id="vehicleDoc" accept="image/*,.pdf" style="display:none;" required /></div>
      </div>
      <button class="btn btn-primary btn-block btn-lg" type="submit">Submit application</button>
    </form>`;
}

function bindApplyForm() {
  [['cnic-drop', 'cnicDoc'], ['licenseDrop', 'licenseDoc'], ['vehicleDrop', 'vehicleDoc']].forEach(([dropId, inputId]) => {
    const drop = document.getElementById(dropId);
    const input = document.getElementById(inputId);
    drop.addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      if (input.files[0]) {
        drop.classList.add('has-file');
        drop.firstChild.textContent = `Selected: ${input.files[0].name}`;
      }
    });
  });

  // Best-effort client-side OCR: try to lift a CNIC-shaped number (#####-#######-#)
  // out of the uploaded photo and pre-fill the field. This never blocks
  // submission — if it fails or finds nothing, the applicant just types it in.
  document.getElementById('cnicDoc').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file || !file.type.startsWith('image/') || typeof Tesseract === 'undefined') return;
    const statusEl = document.getElementById('ocr-status');
    statusEl.textContent = 'Scanning document for your CNIC number…';
    try {
      const { data } = await Tesseract.recognize(file, 'eng', { workerPath: '/assets/vendor/worker.min.js' });
      const match = data.text.match(/\d{5}-?\d{7}-?\d{1}/);
      if (match) {
        const formatted = match[0].replace(/[^0-9]/g, '').replace(/(\d{5})(\d{7})(\d{1})/, '$1-$2-$3');
        document.getElementById('cnic-number-input').value = formatted;
        statusEl.textContent = 'CNIC number auto-filled from your document — please double-check it.';
      } else {
        statusEl.textContent = "Couldn't auto-read a CNIC number — please enter it manually.";
      }
    } catch {
      statusEl.textContent = '';
    }
  });

  document.getElementById('apply-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const formData = new FormData(e.target);
    try {
      await api.postForm('/drivers/apply', formData);
      toast('Application submitted for review.', { type: 'success' });
      loadApplyView();
    } catch (err) {
      toastError(err);
    }
  });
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
    toast('Profile photo updated.', { type: 'success' });
  });

  document.getElementById('profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const { user: updated } = await api.patch('/users/me', { name: fd.get('name'), phone: fd.get('phone') });
      Auth.updateUser(updated);
      Object.assign(user, updated);
      renderTopbarAvatar();
      toast('Profile updated.', { type: 'success' });
    } catch (err) { toastError(err); }
  });
}
async function loadProfile() {
  const { user: fresh } = await api.get('/auth/me');
  Object.assign(user, fresh);
  Auth.updateUser(user);
  syncDriverModeButton();
  document.getElementById('profile-name').value = user.name;
  document.getElementById('profile-phone').value = user.phone;
  document.getElementById('profile-email').value = user.email;
  const avatarEl = document.getElementById('profile-avatar');
  avatarEl.innerHTML = user.avatar_path ? `<img src="${user.avatar_path}" alt="" />` : Auth.initials(user.name);

  const driverStatusEl = document.getElementById('profile-driver-status');
  if (user.is_driver_enabled) {
    driverStatusEl.innerHTML = `<span class="badge badge-success">Verified driver</span> <span class="muted" style="font-size:var(--fs-sm);">Rating ${Number(user.rating_avg || 5).toFixed(1)} (${user.rating_count || 0} rides)</span>`;
  } else {
    driverStatusEl.innerHTML = `<a href="#" class="muted" onclick="switchView('apply'); return false;">Apply to become a driver &rarr;</a>`;
  }
}

// =====================================================================
// RATE RIDE MODAL
// =====================================================================
let rateStars = 0;
let rateRideId = null;
function setupRateModal() {
  document.querySelectorAll('#rate-stars span').forEach((star) => {
    star.addEventListener('click', () => {
      rateStars = Number(star.dataset.star);
      document.querySelectorAll('#rate-stars span').forEach((s) => s.classList.toggle('active', Number(s.dataset.star) <= rateStars));
    });
  });
  document.getElementById('rate-submit').addEventListener('click', async () => {
    if (!rateStars) return toast('Pick a star rating first.', { type: 'error' });
    try {
      await api.post(`/rides/${rateRideId}/rate`, { stars: rateStars, review: document.getElementById('rate-review').value });
      toast('Thanks for your feedback!', { type: 'success' });
      closeRateModal();
      dismissCompletedRide();
    } catch (err) { toastError(err); }
  });
  document.getElementById('rate-skip').addEventListener('click', () => { closeRateModal(); dismissCompletedRide(); });
}
function openRateModal(rideId) {
  rateRideId = rideId;
  rateStars = 0;
  document.querySelectorAll('#rate-stars span').forEach((s) => s.classList.remove('active'));
  document.getElementById('rate-review').value = '';
  document.getElementById('rate-modal').style.display = 'flex';
}
function closeRateModal() { document.getElementById('rate-modal').style.display = 'none'; }

// Triggered here, at the very end of the file, so it runs only after every
// module-level `let`/`const` above (bookMap, currentRide, etc.) has already
// been declared — calling init() synchronously at the top of the file was
// the actual cause of the "everything is broken" bug: setupBookView() ran
// before its own state variables existed yet.
if (user) init();
