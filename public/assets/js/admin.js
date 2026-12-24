const user = Auth.guard({ requireAdmin: true });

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
  document.querySelectorAll('.side-link[data-view]').forEach((btn) => btn.addEventListener('click', () => {
    switchView(btn.dataset.view);
    document.getElementById('sidebar')?.classList.remove('open');
  }));
  requestAnimationFrame(updateSideIndicator);
  window.addEventListener('resize', updateSideIndicator);
  document.fonts?.ready?.then(updateSideIndicator);
  document.addEventListener('rydo:themechange', () => {
    if (lastStats) renderRidesChart(lastStats.dailyRides || []);
  });

  safeRun('brand logo', () => {
    document.getElementById('side-brand').innerHTML = RydoLogo.lockup({ size: 30, wordClass: 'brand-word brand-word-dark' });
  });
  safeRun('avatar', () => { document.getElementById('topbar-avatar').textContent = Auth.initials(user.name); });
  safeRun('ride filter', () => document.getElementById('ride-status-filter').addEventListener('change', loadRides));
  safeRun('user search', () => document.getElementById('user-search').addEventListener('input', debounce(loadUsers, 350)));

  safeRun('overview (initial load)', loadOverview);
}

const VIEW_TITLES = { overview: 'Overview', drivers: 'Driver verification', users: 'Users', rides: 'Rides', carpool: 'Carpool groups', fares: 'Fare & traffic config', complaints: 'Complaints' };
const VIEW_LOADERS = { overview: loadOverview, drivers: loadDrivers, users: loadUsers, rides: loadRides, carpool: loadCarpool, fares: loadFares, complaints: loadComplaints };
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
  safeRun(`${name} view`, () => VIEW_LOADERS[name]());
}

function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

// =====================================================================
// OVERVIEW
// =====================================================================
let ridesChart;
let lastStats = null;
function renderRidesChart(dailyRides) {
  const ctx = document.getElementById('rides-chart');
  if (!ctx) return;
  const isLight = document.documentElement.dataset.theme === 'light';
  const tickColor = isLight ? '#475569' : '#94a3b8';
  const gridColor = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.07)';
  const labels = dailyRides.length ? dailyRides.map((d) => d.day.slice(5)) : ['No rides yet'];
  const data = dailyRides.length ? dailyRides.map((d) => Number(d.rides)) : [0];
  if (ridesChart) ridesChart.destroy();
  ridesChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [{ label: 'Rides requested', data, backgroundColor: isLight ? '#2f6fed' : '#2fe6d6', borderRadius: 6 }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { color: tickColor }, grid: { display: false } },
        y: { beginAtZero: true, ticks: { precision: 0, color: tickColor }, grid: { color: gridColor } },
      },
    },
  });
}

async function loadOverview() {
  const s = await api.get('/admin/stats');
  lastStats = s;
  document.getElementById('stat-users').textContent = s.totalUsers;
  document.getElementById('stat-drivers').textContent = s.totalDrivers;
  document.getElementById('stat-pending-drivers').textContent = s.pendingDrivers ? `${s.pendingDrivers} pending review` : 'none pending';
  document.getElementById('stat-active-rides').textContent = s.activeRides;
  document.getElementById('stat-completed-rides').textContent = s.completedRides;
  document.getElementById('stat-revenue').textContent = `PKR ${Number(s.revenue || 0).toFixed(0)}`;
  document.getElementById('stat-complaints').textContent = s.openComplaints;
  document.getElementById('pending-pill').style.display = s.pendingDrivers ? 'inline-block' : 'none';
  document.getElementById('pending-pill').textContent = s.pendingDrivers;
  document.getElementById('complaints-pill').style.display = s.openComplaints ? 'inline-block' : 'none';
  document.getElementById('complaints-pill').textContent = s.openComplaints;
  renderRidesChart(s.dailyRides || []);
}

// =====================================================================
// DRIVER VERIFICATION
// =====================================================================
async function loadDrivers() {
  const { applications } = await api.get('/admin/drivers/applications?status=pending');
  const el = document.getElementById('drivers-list');
  el.innerHTML = applications.length
    ? applications.map((a) => `
      <div class="list-row" data-app-id="${a.id}">
        <div class="avatar avatar-sm">${Auth.initials(a.applicant_name)}</div>
        <div class="list-row-main">
          <h4>${a.applicant_name} &middot; ${a.vehicle_type}</h4>
          <p>${a.vehicle_make} ${a.vehicle_model} (${a.vehicle_plate}) &middot; ${a.email}</p>
          <p style="margin-top:4px;"><a href="${a.cnic_doc_path}" target="_blank" style="color:var(--accent);">CNIC</a> &middot;
             <a href="${a.license_doc_path}" target="_blank" style="color:var(--accent);">License</a> &middot;
             <a href="${a.vehicle_doc_path}" target="_blank" style="color:var(--accent);">Vehicle doc</a></p>
        </div>
        <button class="btn btn-accent btn-sm" data-approve>Approve</button>
        <button class="btn btn-ghost btn-sm" data-reject>Reject</button>
      </div>`).join('')
    : `<div class="empty-state">${RydoArt.emptyRoad(90)}<p>No pending driver applications.</p></div>`;

  el.querySelectorAll('[data-approve]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = btn.closest('[data-app-id]').dataset.appId;
    await api.post(`/admin/drivers/applications/${id}/approve`);
    toast('Driver approved.', { type: 'success' });
    loadDrivers(); loadOverview();
  }));
  el.querySelectorAll('[data-reject]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = btn.closest('[data-app-id]').dataset.appId;
    const reason = prompt('Reason for rejection:', 'Documents could not be verified.');
    if (reason === null) return;
    await api.post(`/admin/drivers/applications/${id}/reject`, { reason });
    toast('Application rejected.', { type: 'info' });
    loadDrivers(); loadOverview();
  }));
}

// =====================================================================
// USERS
// =====================================================================
async function loadUsers() {
  const q = document.getElementById('user-search').value;
  const { users } = await api.get(`/admin/users${q ? `?query=${encodeURIComponent(q)}` : ''}`);
  document.getElementById('users-table-body').innerHTML = users.map((u) => `
    <tr>
      <td>${u.name}</td>
      <td>${u.email}<br><span class="muted" style="font-size:var(--fs-xs);">${u.phone}</span></td>
      <td>${Number(u.rating_avg || 5).toFixed(1)} (${u.rating_count || 0})</td>
      <td>PKR ${Number(u.wallet_balance || 0).toFixed(0)}</td>
      <td><span class="badge ${u.status === 'active' ? 'badge-success' : 'badge-danger'}">${u.status}</span></td>
      <td><button class="btn btn-ghost btn-sm" data-user-id="${u.id}" data-suspend="${u.status === 'active'}">${u.status === 'active' ? 'Suspend' : 'Reinstate'}</button></td>
    </tr>`).join('');

  document.querySelectorAll('[data-suspend]').forEach((btn) => btn.addEventListener('click', async () => {
    await api.post(`/admin/users/${btn.dataset.userId}/suspend`, { suspend: btn.dataset.suspend === 'true' });
    loadUsers();
  }));
}

// =====================================================================
// RIDES
// =====================================================================
async function loadRides() {
  const status = document.getElementById('ride-status-filter').value;
  const { rides } = await api.get(`/admin/rides${status ? `?status=${status}` : ''}`);
  document.getElementById('rides-table-body').innerHTML = rides.map((r) => `
    <tr>
      <td>${r.pickup_label.split(',')[0]} &rarr; ${r.drop_label.split(',')[0]}</td>
      <td>${r.rider_name}</td>
      <td>${r.driver_name || '—'}</td>
      <td style="text-transform:capitalize;">${r.vehicle_type}</td>
      <td>${r.final_fare ? `PKR ${r.final_fare}` : `~PKR ${r.fare_estimate}`}</td>
      <td><span class="badge badge-info">${r.status.replace('_', ' ')}</span></td>
      <td>${r.payment_method} / ${r.payment_status}</td>
    </tr>`).join('');
}

// =====================================================================
// CARPOOL
// =====================================================================
async function loadCarpool() {
  const { groups } = await api.get('/admin/carpool');
  document.getElementById('carpool-list').innerHTML = groups.length
    ? groups.map((g) => `
      <div class="card-tight card" style="margin-bottom:var(--sp-3);">
        <div style="display:flex; justify-content:space-between; margin-bottom:8px;"><strong>Group #${g.id}</strong><span class="badge badge-info">${g.status}</span></div>
        ${g.members.map((m) => `<p class="muted" style="font-size:var(--fs-sm);">#${m.pickup_sequence} ${m.name} — ${m.status} — PKR ${m.fare_estimate}</p>`).join('')}
      </div>`).join('')
    : `<div class="empty-state">${RydoArt.emptyRoad(90)}<p>No carpool groups yet.</p></div>`;
}

// =====================================================================
// FARE / TRAFFIC CONFIG
// =====================================================================
async function loadFares() {
  const { fareConfig, trafficLevels } = await api.get('/admin/fare-config');
  document.getElementById('fare-config-list').innerHTML = fareConfig.map((f) => `
    <form class="fare-config-row" data-vehicle="${f.vehicle_type}" style="margin-bottom:var(--sp-4); padding-bottom:var(--sp-4); border-bottom:1px solid var(--border);">
      <strong style="text-transform:capitalize; display:block; margin-bottom:8px;">${f.vehicle_type}</strong>
      <div style="display:grid; grid-template-columns:repeat(2,1fr); gap:8px; margin-bottom:8px;">
        <div class="field" style="margin:0;"><label>Base fare</label><input name="base_fare" type="number" value="${f.base_fare}" /></div>
        <div class="field" style="margin:0;"><label>Per km</label><input name="per_km" type="number" value="${f.per_km}" /></div>
        <div class="field" style="margin:0;"><label>Per min waiting</label><input name="per_min_wait" type="number" value="${f.per_min_wait}" /></div>
        <div class="field" style="margin:0;"><label>Minimum fare</label><input name="min_fare" type="number" value="${f.min_fare}" /></div>
      </div>
      <button class="btn btn-ghost btn-sm" type="submit">Save</button>
    </form>`).join('');

  document.querySelectorAll('.fare-config-row').forEach((form) => form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    await api.put(`/admin/fare-config/${form.dataset.vehicle}`, {
      base_fare: Number(fd.get('base_fare')), per_km: Number(fd.get('per_km')),
      per_min_wait: Number(fd.get('per_min_wait')), min_fare: Number(fd.get('min_fare')),
    });
    toast('Fare rule updated.', { type: 'success' });
  }));

  document.getElementById('traffic-config-list').innerHTML = trafficLevels.map((t) => `
    <form class="traffic-config-row" data-level="${t.level}" style="margin-bottom:var(--sp-4); padding-bottom:var(--sp-4); border-bottom:1px solid var(--border);">
      <strong style="text-transform:capitalize; display:block; margin-bottom:8px;">${t.level}</strong>
      <div style="display:grid; grid-template-columns:repeat(2,1fr); gap:8px; margin-bottom:8px;">
        <div class="field" style="margin:0;"><label>Fare multiplier</label><input name="multiplier" type="number" step="0.01" value="${t.multiplier}" /></div>
        <div class="field" style="margin:0;"><label>Extra PKR / minute</label><input name="extra_per_min" type="number" step="0.1" value="${t.extra_per_min}" /></div>
      </div>
      <button class="btn btn-ghost btn-sm" type="submit">Save</button>
    </form>`).join('');

  document.querySelectorAll('.traffic-config-row').forEach((form) => form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    await api.put(`/admin/traffic-levels/${form.dataset.level}`, { multiplier: Number(fd.get('multiplier')), extra_per_min: Number(fd.get('extra_per_min')) });
    toast('Traffic rule updated.', { type: 'success' });
  }));
}

// =====================================================================
// COMPLAINTS
// =====================================================================
async function loadComplaints() {
  const { complaints } = await api.get('/admin/complaints');
  document.getElementById('complaints-list').innerHTML = complaints.length
    ? complaints.map((c) => `
      <div class="list-row" data-complaint-id="${c.id}">
        <div class="list-row-main">
          <h4>${c.category} — from ${c.complainant_name}${c.against_name ? ` about ${c.against_name}` : ''}</h4>
          <p>${c.description}</p>
        </div>
        <span class="badge ${c.status === 'open' ? 'badge-warning' : c.status === 'resolved' ? 'badge-success' : 'badge-neutral'}">${c.status}</span>
        ${c.status !== 'resolved' && c.status !== 'dismissed' ? `
          <button class="btn btn-accent btn-sm" data-resolve>Resolve</button>
          <button class="btn btn-ghost btn-sm" data-dismiss>Dismiss</button>` : ''}
      </div>`).join('')
    : `<div class="empty-state">${RydoArt.emptyRoad(90)}<p>No complaints filed.</p></div>`;

  document.querySelectorAll('[data-resolve]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = btn.closest('[data-complaint-id]').dataset.complaintId;
    await api.post(`/admin/complaints/${id}/resolve`, { status: 'resolved', adminNotes: 'Resolved by admin.' });
    loadComplaints(); loadOverview();
  }));
  document.querySelectorAll('[data-dismiss]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = btn.closest('[data-complaint-id]').dataset.complaintId;
    await api.post(`/admin/complaints/${id}/resolve`, { status: 'dismissed' });
    loadComplaints(); loadOverview();
  }));
}

// See rider.js for why this is triggered down here rather than at the top.
if (user) init();
