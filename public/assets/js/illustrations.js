// A ghosted version of the brand pin, sitting on an open dashed road —
// "nothing on this road yet" — reused by every empty state instead of a
// generic stroke icon, so even the quiet moments carry the brand.
const RydoArt = {
  emptyRoad(size = 96) {
    return `
      <svg width="${size}" height="${size * 0.72}" viewBox="0 0 160 116" aria-hidden="true">
        <path d="M6 96 Q80 118 154 96" stroke="currentColor" stroke-width="2" stroke-dasharray="1 9" stroke-linecap="round" fill="none" opacity="0.35" />
        <path d="M80 30c-11 0-20 8.4-20 18.8 0 13.6 20 32.6 20 32.6s20-19 20-32.6C100 38.4 91 30 80 30z" fill="none" stroke="currentColor" stroke-width="2.5" opacity="0.4" />
        <circle cx="80" cy="48.4" r="7.2" fill="currentColor" opacity="0.25" />
        <circle cx="112" cy="90" r="3.4" fill="#2fe6d6" opacity="0.8" />
        <path d="M86 78c7 1.4 13 4 18 8.4" stroke="#2fe6d6" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="0.5 6.5" fill="none" opacity="0.8" />
      </svg>`;
  },
};
