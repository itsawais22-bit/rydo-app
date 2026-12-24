// RYDO's mark: a map pin (the destination) trailing into a dashed route that
// ends at a small dot (the next stop) — "a ride from A to B", not a copy of
// any existing ride-hailing logo. Built as inline SVG so it's crisp at any
// size and needs no image asset.
const RydoLogo = {
  mark(size = 40) {
    return `
      <svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
        <defs>
          <linearGradient id="rydo-g" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#2f6fed" />
            <stop offset="1" stop-color="#0b1220" />
          </linearGradient>
        </defs>
        <rect width="64" height="64" rx="18" fill="url(#rydo-g)" />
        <path d="M25 13c-6.9 0-12.3 5.3-12.3 11.9 0 8.6 12.3 20.6 12.3 20.6s12.3-12 12.3-20.6C37.3 18.3 31.9 13 25 13z" fill="#fff"/>
        <circle cx="25" cy="24.6" r="4.6" fill="#0b1220" />
        <path d="M26 45c6.2 1 11.3 3.6 15.4 8.2" stroke="#2fe6d6" stroke-width="3" stroke-linecap="round" stroke-dasharray="0.5 7.5" fill="none"/>
        <circle cx="42.4" cy="54" r="3.6" fill="#2fe6d6" />
      </svg>`;
  },

  /** Full lockup: icon + "RYDO" wordmark. Pass a CSS class to color the word. */
  lockup({ size = 36, wordClass = 'brand-word' } = {}) {
    return `<span class="brand-lockup">${RydoLogo.mark(size)}<span class="${wordClass}">RYDO</span></span>`;
  },
};
