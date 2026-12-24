// Shared Dark / Light theme controller for RYDO.
// Runs immediately to prevent a flash of the wrong theme on reload.
(function () {
  const KEY = 'rydo_theme';
  const saved = localStorage.getItem(KEY) || 'dark';
  document.documentElement.dataset.theme = saved;

  const SUN = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
  const MOON = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';

  function apply(theme) {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(KEY, theme);
    document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
      const isLight = theme === 'light';
      btn.innerHTML = isLight ? MOON : SUN;
      btn.setAttribute('aria-label', isLight ? 'Switch to dark mode' : 'Switch to light mode');
      btn.title = isLight ? 'Dark mode' : 'Light mode';
    });
    document.dispatchEvent(new CustomEvent('rydo:themechange', { detail: { theme } }));
  }

  function toggle() {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    apply(next);
  }

  function initButtons() {
    apply(document.documentElement.dataset.theme || 'dark');
    document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
      if (btn.dataset.themeBound) return;
      btn.dataset.themeBound = '1';
      btn.addEventListener('click', toggle);
    });
  }

  window.RydoTheme = {
    current: () => document.documentElement.dataset.theme || 'dark',
    set: apply,
    toggle,
    init: initButtons,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initButtons);
  } else {
    initButtons();
  }
})();
