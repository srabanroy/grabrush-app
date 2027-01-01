// Photo uploads. The file's own bytes decide what it is, never the name or type the browser sent, and the file itself
// is never kept: every photo is opened, shrunk and saved again as a new picture, so nothing hidden inside it survives.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const sharp = require('sharp');

// Only the decoders for the formats we take. Everything else the library can open stays off.
sharp.block({ operation: ['VipsForeignLoad'] });
sharp.unblock({ operation: ['VipsForeignLoadJpegBuffer', 'VipsForeignLoadPngBuffer', 'VipsForeignLoadWebpBuffer', 'VipsForeignLoadNsgifBuffer'] });
sharp.cache(false);

// Photos are the API's data: /uploads/... is a folder inside the API.
const dataDir = path.join(__dirname, '..');
const PHOTO_URL = /^\/uploads\/(products|avatars)\/[\w-]+\.(jpe?g|png|webp|gif)$/i;
// Sharp on a phone's full width, and around 100 KB.
const LONGEST_SIDE = 1200;
const QUALITY = 76;
// A small file can claim to be a gigantic picture and use up the server's memory.
const MAX_PIXELS = 60 * 1000 * 1000;
const AT_ONCE = 2;

class PhotoError extends Error {}

function isPicture(bytes) {
  const text = (from, to) => bytes.toString('latin1', from, to);
  if (bytes.length < 12) return false;
  if (text(4, 8) === 'ftyp' && /^(hei|hev|mif|msf)/.test(text(8, 12))) throw new PhotoError('This is an iPhone HEIC photo. Save it as JPG, or upload it from the iPhone itself.');
  return (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) || text(0, 8) === '\x89PNG\r\n\x1a\n'
    || ['GIF87a', 'GIF89a'].includes(text(0, 6)) || (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP');
}

// Opening large photos takes memory, so only a few are opened at the same time.
let busy = 0;
const waiting = [];
async function inTurn(work) {
  if (busy >= AT_ONCE) await new Promise(resolve => waiting.push(resolve));
  else busy++;
  try { return await work(); } finally {
    const next = waiting.shift();
    if (next) next(); else busy--;
  }
}

// The picture alone, upright and shrunk. Location and other data phones add are left out.
async function cleanPhoto(bytes) {
  if (!isPicture(bytes)) throw new PhotoError('Only JPG, PNG, WEBP, and GIF images are allowed');
  return inTurn(async () => {
    const image = () => sharp(bytes, { limitInputPixels: MAX_PIXELS });
    let size;
    try { size = await image().metadata(); } catch (error) {
      throw new PhotoError(/pixel limit/.test(error.message) ? 'This photo has too many pixels. Save a smaller copy and try again.' : 'This photo is damaged or not a real picture');
    }
    if (size.width * size.height > MAX_PIXELS) throw new PhotoError('This photo has too many pixels. Save a smaller copy and try again.');
    try {
      return await image().rotate().resize(LONGEST_SIDE, LONGEST_SIDE, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: QUALITY }).timeout({ seconds: 20 }).toBuffer();
    } catch { throw new PhotoError('This photo is damaged or not a real picture'); }
  });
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
    try {
      const photo = await cleanPhoto(req.file.buffer);
      const name = `${crypto.randomUUID()}.webp`;
      await fs.promises.writeFile(path.join(directory, name), photo, { flag: 'wx' });
      req.photoUrl = `/uploads/${folder}/${name}`;
      next();
    } catch (failure) { if (failure instanceof PhotoError) refuse(failure.message); else next(failure); }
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
