const fs = require('fs');
const path = require('path');
const multer = require('multer');
const config = require('../config');

['docs', 'avatars'].forEach((sub) => fs.mkdirSync(path.join(config.uploadsDir, sub), { recursive: true }));

function storageFor(subfolder) {
  return multer.diskStorage({
    destination: (req, file, cb) => cb(null, path.join(config.uploadsDir, subfolder)),
    filename: (req, file, cb) => {
      const safeExt = path.extname(file.originalname).slice(0, 8).replace(/[^a-zA-Z0-9.]/g, '');
      const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}${safeExt}`;
      cb(null, unique);
    },
  });
}

const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);

function fileFilter(req, file, cb) {
  if (!ALLOWED_MIME.has(file.mimetype)) {
    return cb(new Error('Only JPG, PNG, WEBP, or PDF files are allowed.'));
  }
  cb(null, true);
}

const uploadDocs = multer({
  storage: storageFor('docs'),
  fileFilter,
  limits: { fileSize: 8 * 1024 * 1024 },
});

const uploadAvatar = multer({
  storage: storageFor('avatars'),
  fileFilter,
  limits: { fileSize: 4 * 1024 * 1024 },
});

module.exports = { uploadDocs, uploadAvatar };
