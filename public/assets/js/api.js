// Every API call in the app goes through here, so auth headers and error
// shapes only need to be handled in one place.
const RYDO_API_BASE = '/api';

async function apiRequest(method, path, { body, isForm } = {}) {
  const token = localStorage.getItem('rydo_token');
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (!isForm) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${RYDO_API_BASE}${path}`, {
    method,
    headers,
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  });

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    if (res.status === 401 && token) {
      // Session died server-side (expired/invalid) — send them back to auth.
      localStorage.removeItem('rydo_token');
      localStorage.removeItem('rydo_user');
      if (!location.pathname.includes('auth')) location.href = '/auth';
    }
    const err = new Error(data?.error || 'Something went wrong. Please try again.');
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

const api = {
  get: (path) => apiRequest('GET', path),
  post: (path, body) => apiRequest('POST', path, { body }),
  patch: (path, body) => apiRequest('PATCH', path, { body }),
  put: (path, body) => apiRequest('PUT', path, { body }),
  postForm: (path, formData) => apiRequest('POST', path, { body: formData, isForm: true }),
};
