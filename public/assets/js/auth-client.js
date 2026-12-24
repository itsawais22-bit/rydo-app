const Auth = {
  getToken: () => localStorage.getItem('rydo_token'),
  getUser: () => {
    try {
      return JSON.parse(localStorage.getItem('rydo_user') || 'null');
    } catch {
      return null;
    }
  },
  setSession(token, user) {
    localStorage.setItem('rydo_token', token);
    localStorage.setItem('rydo_user', JSON.stringify(user));
  },
  updateUser(user) {
    localStorage.setItem('rydo_user', JSON.stringify(user));
  },
  logout() {
    localStorage.removeItem('rydo_token');
    localStorage.removeItem('rydo_user');
    location.href = '/auth';
  },
  isLoggedIn() {
    return !!Auth.getToken();
  },
  /** Call at the top of a protected page. Redirects if not signed in, or if
   * the page requires a role the user doesn't have. */
  guard({ requireAdmin = false } = {}) {
    if (!Auth.isLoggedIn()) {
      location.href = '/auth';
      return null;
    }
    const user = Auth.getUser();
    if (requireAdmin && !user?.is_admin) {
      location.href = '/rider';
      return null;
    }
    return user;
  },
  initials(name) {
    if (!name) return '?';
    return name
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0].toUpperCase())
      .join('');
  },
};
