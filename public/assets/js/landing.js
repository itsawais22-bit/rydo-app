function safeRun(label, fn) {
  try { return fn(); } catch (err) { console.error(`[RYDO] "${label}" failed to start:`, err); }
}

const hasGsap = typeof gsap !== 'undefined';
if (hasGsap && typeof ScrollTrigger !== 'undefined') gsap.registerPlugin(ScrollTrigger);

safeRun('brand logo', () => {
  document.getElementById('nav-brand').innerHTML = RydoLogo.lockup({ wordClass: 'brand-word brand-word-dark' });
  document.getElementById('footer-brand').innerHTML = RydoLogo.lockup({ size: 30, wordClass: 'brand-word brand-word-dark' });
});
safeRun('footer year', () => { document.getElementById('footer-year').textContent = new Date().getFullYear(); });

// --- Hero 3D scene ---------------------------------------------------
// Loaded dynamically (not a static top-level import): if this one module
// ever fails to load, the rest of this page's JS — nav, scroll reveals,
// the fare widget, the fare table — must keep working regardless.
const canvas = document.getElementById('hero-canvas');
if (canvas) {
  import('./three-hero.js')
    .then(({ initRydoHero }) => initRydoHero(canvas))
    .catch((err) => console.error('[RYDO] "3D hero" failed to start:', err));
}

// --- Branded loader → hero entrance choreography -------------------------
// The loader buys a brief, deliberate "arrival" moment instead of content
// popping in piecemeal; it always hides (minimum 500ms, maximum 1800ms)
// even if GSAP never loads, so a slow or blocked script can never leave a
// visitor staring at a loading screen forever.
safeRun('loader + hero entrance', () => {
  const loader = document.getElementById('rydo-loader');
  const minWait = new Promise((r) => setTimeout(r, 550));
  const maxWait = new Promise((r) => setTimeout(r, 1800));
  const ready = window.__rydoHeroReady || Promise.resolve();

  Promise.race([Promise.all([minWait, ready]), maxWait]).finally(() => {
    loader?.classList.add('hide');
    playHeroEntrance();
  });
});

function playHeroEntrance() {
  const lines = document.querySelectorAll('.line-inner');
  const reveals = document.querySelectorAll('.hero-copy .hero-reveal, .fare-widget, .scroll-cue');
  const floats = document.querySelectorAll('.float-card-offer, .float-card-rating');

  if (!hasGsap) {
    // No-GSAP fallback: just show everything immediately via CSS classes.
    lines.forEach((l) => (l.style.transform = 'translateY(0)'));
    reveals.forEach((r) => (r.style.opacity = '1'));
    floats.forEach((f) => (f.style.opacity = '1'));
    return;
  }

  const tl = gsap.timeline({ defaults: { ease: 'power3.out' } });
  tl.to(lines, { y: 0, duration: 0.9, stagger: 0.1 })
    .to('.hero-eyebrow-free', { opacity: 1, y: 0, duration: 0.5 }, '-=0.6')
    .to('.lede.hero-reveal', { opacity: 1, duration: 0.6 }, '-=0.4')
    .to('.hero-ctas.hero-reveal', { opacity: 1, duration: 0.5 }, '-=0.35')
    .fromTo('.fare-widget', { opacity: 0, x: 36, rotate: -1.5 }, { opacity: 1, x: 0, rotate: 0, duration: 0.8 }, '-=0.5')
    .to('.scroll-cue', { opacity: 1, duration: 0.4 }, '-=0.2')
    .fromTo(floats, { opacity: 0, scale: 0.9 }, { opacity: 1, scale: 1, duration: 0.6, stagger: 0.25 }, '-=0.5');
}

// --- Nav background on scroll ----------------------------------------
safeRun('nav scroll effect', () => {
  const nav = document.getElementById('nav');
  window.addEventListener('scroll', () => nav.classList.toggle('scrolled', window.scrollY > 40), { passive: true });
});

// --- Scroll-driven reveals + journey progress line -----------------------
safeRun('scroll reveals', () => {
  if (hasGsap && typeof ScrollTrigger !== 'undefined') {
    gsap.utils.toArray('.reveal').forEach((el, i) => {
      gsap.fromTo(
        el,
        { opacity: 0, y: 28 },
        {
          opacity: 1, y: 0, duration: 0.7, ease: 'power3.out',
          delay: (i % 3) * 0.06,
          scrollTrigger: { trigger: el, start: 'top 86%' },
        }
      );
    });
    const journeyFill = document.getElementById('journey-fill');
    if (journeyFill) {
      gsap.to(journeyFill, {
        scaleY: 1, ease: 'none',
        scrollTrigger: { trigger: '#journey-list', start: 'top 70%', end: 'bottom 60%', scrub: 0.6 },
      });
    }
    gsap.utils.toArray('.count-up').forEach((el) => {
      const target = Number(el.dataset.countTo);
      const obj = { v: 0 };
      ScrollTrigger.create({
        trigger: el, start: 'top 90%', once: true,
        onEnter: () => gsap.to(obj, { v: target, duration: 1.1, ease: 'power2.out', onUpdate: () => (el.textContent = Math.round(obj.v)) }),
      });
    });
  } else {
    // Fallback with no motion library: just make everything visible.
    document.querySelectorAll('.reveal').forEach((el) => el.classList.add('is-visible'));
    document.getElementById('journey-fill')?.style.setProperty('transform', 'scaleY(1)');
    document.querySelectorAll('.count-up').forEach((el) => (el.textContent = el.dataset.countTo));
  }
});

// --- Live fare widget ---------------------------------------------------
const DEMO_PICKUP = { lat: 33.6844, lng: 73.0479, label: 'Demo pickup' };
const TRAFFIC_LEVELS = ['low', 'medium', 'high', 'severe'];
const TRAFFIC_LABELS = { low: 'Light', medium: 'Medium', high: 'Heavy', severe: 'Severe' };
let selectedVehicle = 'rickshaw';

const vehicleButtons = document.querySelectorAll('.vehicle-pick button');
const distanceRange = document.getElementById('distance-range');
const trafficRange = document.getElementById('traffic-range');
const distanceLabel = document.getElementById('distance-label');
const trafficLabel = document.getElementById('traffic-label');
const breakdownEl = document.getElementById('fare-breakdown');

function demoDrop(distanceKm) {
  // The backend applies a 1.3x road-distance factor on top of the straight
  // line, so the straight line is shortened first to land on the slider's
  // intended road distance.
  const straightLineKm = distanceKm / 1.3;
  const deg = straightLineKm / 111; // ~111km per degree of latitude
  return { lat: DEMO_PICKUP.lat + deg, lng: DEMO_PICKUP.lng, label: 'Demo destination' };
}

async function refreshFareWidget() {
  const distanceKm = Number(distanceRange.value);
  const trafficLevel = TRAFFIC_LEVELS[Number(trafficRange.value)];
  distanceLabel.textContent = `${distanceKm.toFixed(1)} km`;
  trafficLabel.textContent = TRAFFIC_LABELS[trafficLevel];

  try {
    const { fare } = await api.post('/rides/estimate', {
      pickup: DEMO_PICKUP,
      drop: demoDrop(distanceKm),
      vehicleType: selectedVehicle,
      trafficLevel,
    });
    breakdownEl.innerHTML = `
      ${fare.breakdown.map((l) => `<div class="fare-line"><span>${l.label}</span><span>PKR ${l.amount.toFixed(0)}</span></div>`).join('')}
      <div class="fare-total"><span>Estimated total</span><span>PKR ${fare.total.toFixed(0)}</span></div>
    `;
  } catch {
    breakdownEl.innerHTML = `<p class="muted-dark">Couldn't reach the fare engine. Is the server running?</p>`;
  }
}

safeRun('fare widget wiring', () => {
  vehicleButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      vehicleButtons.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      selectedVehicle = btn.dataset.vehicle;
      refreshFareWidget();
    });
  });
  distanceRange.addEventListener('input', refreshFareWidget);
  trafficRange.addEventListener('input', refreshFareWidget);
  refreshFareWidget();
});

// --- Fare transparency table --------------------------------------------
api.get('/rides/fare-config').then(({ fareConfig }) => {
  const order = { bike: 0, rickshaw: 1, car: 2 };
  const rows = [...fareConfig].sort((a, b) => order[a.vehicle_type] - order[b.vehicle_type]);
  document.getElementById('fare-table-body').innerHTML = rows
    .map(
      (r) => `<tr>
        <td class="vehicle">${r.vehicle_type}</td>
        <td>PKR ${r.base_fare}</td>
        <td>PKR ${r.per_km}</td>
        <td>PKR ${r.per_min_wait}</td>
        <td>PKR ${r.min_fare}</td>
      </tr>`
    )
    .join('');
}).catch(() => {
  document.getElementById('fare-table-body').innerHTML = `<tr><td colspan="5">Fare data is temporarily unavailable.</td></tr>`;
});
