// Photo uploads. The file's own bytes decide what it is, never the name or type the browser sent.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');

// Photos are the API's data: /uploads/... is a folder inside the API.
const dataDir = path.join(__dirname, '..');
const PHOTO_URL = /^\/uploads\/(products|avatars)\/[\w-]+\.(jpe?g|png|webp|gif)$/i;

function imageExtension(bytes) {
  const text = (from, to) => bytes.toString('latin1', from, to);
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (text(0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
  if (['GIF87a', 'GIF89a'].includes(text(0, 6))) return 'gif';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp';
  return null;
}

// Express middleware for one photo. Put it after the sign-in check. Sets req.photoUrl once the photo is saved.
function photoUpload(field, folder, maxMegabytes) {
  const directory = path.join(dataDir, 'uploads', folder);
  fs.mkdirSync(directory, { recursive: true });
  const receive = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxMegabytes * 1024 * 1024, files: 1 } }).single(field);
  return (req, res, next) => receive(req, res, async error => {
    const refuse = message => res.status(400).json({ success: false, error: message });
    if (error) return refuse(error.code === 'LIMIT_FILE_SIZE' ? `Image must be ${maxMegabytes} MB or smaller` : 'Invalid image upload');
    if (!req.file) return next();
    const extension = imageExtension(req.file.buffer);
    if (!extension) return refuse('Only JPG, PNG, WEBP, and GIF images are allowed');
    try {
      const name = `${crypto.randomUUID()}.${extension}`;
      await fs.promises.writeFile(path.join(directory, name), req.file.buffer, { flag: 'wx' });
      req.photoUrl = `/uploads/${folder}/${name}`;
      next();
    } catch (failure) { next(failure); }
  });
}

// Removes a photo this app saved. Any other address or path is left alone.
function removePhoto(url) {
  if (typeof url !== 'string' || !PHOTO_URL.test(url)) return;
  fs.promises.unlink(path.join(dataDir, url)).catch(() => {});
}

// Goes in front of the static files. Uploads are shown as pictures and never run as pages.
function guardUploads(req, res, next) {
  if (!PHOTO_URL.test(`/uploads${req.path}`)) return res.status(404).end();
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
  next();
}

module.exports = { PHOTO_URL, photoUpload, removePhoto, guardUploads };
