function connectRydoSocket() {
  const token = Auth.getToken();
  if (!token || window.rydoSocket) return window.rydoSocket;

  const socket = io({ auth: { token } });
  socket.on('notification', (n) => {
    toast(n.body, { title: n.title, type: n.type === 'ride_cancelled' ? 'error' : 'info' });
    document.dispatchEvent(new CustomEvent('rydo:notification', { detail: n }));
  });
  window.rydoSocket = socket;
  return socket;
}
