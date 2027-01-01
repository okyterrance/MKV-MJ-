async function request(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error(data?.message || data?.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = data?.error || '';
    throw err;
  }
  return data;
}

export const api = {
  getAuthStatus: () => request('/api/auth/status'),
  verifyPin: (pin) => request('/api/auth/verify-pin', { method: 'POST', body: JSON.stringify({ pin }) }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  changePin: (currentPin, newPin) =>
    request('/api/auth/change-pin', {
      method: 'POST',
      body: JSON.stringify({ currentPin, newPin }),
    }),
  getData: () => request('/api/data'),
  addPlayer: (seasonId, name) =>
    request('/api/players', { method: 'POST', body: JSON.stringify({ seasonId, name }) }),
  deletePlayer: (id) => request(`/api/players/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  addRound: (payload) =>
    request('/api/rounds', { method: 'POST', body: JSON.stringify(payload) }),
  deleteRound: (id) => request(`/api/rounds/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  updateSeason: (id, payload) =>
    request(`/api/seasons/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
};
