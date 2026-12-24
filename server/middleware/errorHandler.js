/** Wraps an async route handler so a thrown/rejected error reaches
 * errorMiddleware instead of crashing the process or hanging the request. */
function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function notFound(req, res) {
  res.status(404).json({ error: 'Not found.' });
}

// eslint-disable-next-line no-unused-vars
function errorMiddleware(err, req, res, next) {
  console.error(err);
  if (err.message && err.message.includes('Only JPG, PNG, WEBP')) {
    return res.status(400).json({ error: err.message });
  }
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ error: 'That file is too large.' });
  }
  res.status(err.status || 500).json({ error: err.message || 'Something went wrong on our end.' });
}

module.exports = { asyncHandler, notFound, errorMiddleware };
