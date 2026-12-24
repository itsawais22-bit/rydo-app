// Thin wrapper around Leaflet + OpenStreetMap (free, no API key) for every
// map the app needs: picking pickup/drop, showing nearby drivers, and
// animating a driver's position during a live ride.
const MapUtils = {
  DEFAULT_CENTER: [33.6844, 73.0479], // Islamabad — used only as a fallback

  createMap(elId, center = MapUtils.DEFAULT_CENTER, zoom = 13) {
    const map = L.map(elId, { zoomControl: true, attributionControl: true }).setView(center, zoom);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);
    return map;
  },

  pinIcon(color) {
    return L.divIcon({
      className: 'rydo-pin',
      html: `<span style="
        display:block;width:16px;height:16px;border-radius:50% 50% 50% 0;
        background:${color};transform:rotate(-45deg);
        box-shadow:0 0 0 4px ${color}33, 0 4px 10px rgba(0,0,0,.3);"></span>`,
      iconSize: [16, 16],
      iconAnchor: [8, 16],
    });
  },

  carIcon(rotation = 0) {
    return L.divIcon({
      className: 'rydo-car',
      html: `<div style="transform:rotate(${rotation}deg);font-size:22px;line-height:1;">🚗</div>`,
      iconSize: [26, 26],
      iconAnchor: [13, 13],
    });
  },

  /** Free-text address search via OSM Nominatim. Returns [{label, lat, lng}]. */
  async searchAddress(query) {
    if (!query || query.trim().length < 3) return [];
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&q=${encodeURIComponent(query)}`;
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      const rows = await res.json();
      return rows.map((r) => ({ label: r.display_name, lat: parseFloat(r.lat), lng: parseFloat(r.lon) }));
    } catch {
      return [];
    }
  },

  /** Turns a clicked lat/lng into a readable place name via OSM Nominatim. */
  async reverseGeocode(lat, lng) {
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}`;
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      const data = await res.json();
      return data?.display_name || `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    } catch {
      return `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    }
  },

  /** A straight dashed preview line between two points. This app has no
   * turn-by-turn routing engine, so it's drawn as a direct line rather than
   * implying a real road path — the distance/fare math separately applies a
   * 1.3x road-distance factor to approximate the real route length. */
  drawRouteLine(map, from, to) {
    return L.polyline([from, to], { color: '#2fe6d6', weight: 3, dashArray: '2 10', opacity: 0.9 }).addTo(map);
  },

  /** Animates a marker from its current position to a new one over `ms`. */
  animateMarkerTo(marker, toLatLng, ms = 1500) {
    const from = marker.getLatLng();
    const start = performance.now();
    function step(now) {
      const t = Math.min(1, (now - start) / ms);
      const lat = from.lat + (toLatLng[0] - from.lat) * t;
      const lng = from.lng + (toLatLng[1] - from.lng) * t;
      marker.setLatLng([lat, lng]);
      if (t < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  },
};
