// A product's photos: the main one in image_url, the rest in more_photos. Each is a web link or a photo uploaded here.
const { executeQuery } = require('../database');
const { PHOTO_URL, removePhoto } = require('./uploads');

const MAX_PHOTOS = 8;
const MAX_LINK = 500;
// Uploaded but not put on a product within this time, a photo is deleted.
const UNUSED_HOURS = 24;

const isImageUrl = value => /^https?:\/\/[^\s"<>]+$/i.test(value);

function photosOf(product) {
  let more = [];
  try { more = JSON.parse(product.more_photos || '[]'); } catch { /* none */ }
  return [product.image_url, ...(Array.isArray(more) ? more : [])].filter(Boolean);
}

// A list of photos as the two columns they are saved in.
const photoColumns = photos => ({ image_url: photos[0] || null, more_photos: photos.length > 1 ? JSON.stringify(photos.slice(1)) : null });

// Photos sent with a product form: an array, or the same as JSON text. Undefined when the form has none.
function readPhotos(value) {
  if (value === undefined) return undefined;
  let photos = value;
  if (typeof value === 'string') { try { photos = JSON.parse(value || '[]'); } catch { return null; } }
  return Array.isArray(photos) && photos.every(p => typeof p === 'string') ? [...new Set(photos.map(p => p.trim()).filter(Boolean))] : null;
}

// Photos this store may use: those it uploaded, and those already on its products.
async function ownPhotos(vendorId) {
  const [uploads, products] = await Promise.all([
    executeQuery('SELECT url FROM photo_uploads WHERE vendor_id = ?', [vendorId]),
    executeQuery('SELECT image_url, more_photos FROM products WHERE vendor_id = ?', [vendorId])
  ]);
  if (!uploads.success || !products.success) throw new Error('Loading the store\'s photos failed');
  return new Set([...uploads.data.map(u => u.url), ...products.data.flatMap(photosOf)]);
}

// Says what is wrong with a list of photos, or null.
function photosError(photos, own) {
  if (!photos) return 'The photos could not be read';
  if (photos.length > MAX_PHOTOS) return `Use at most ${MAX_PHOTOS} photos for one product`;
  for (const url of photos) {
    if (own.has(url)) continue;
    if (PHOTO_URL.test(url)) return 'An uploaded photo is no longer here. Add it again.';
    if (!isImageUrl(url)) return 'A photo link must start with http:// or https://';
    if (url.length > MAX_LINK) return `A photo link can have at most ${MAX_LINK} characters`;
  }
  return null;
}

const rememberUpload = (url, vendorId) => executeQuery('INSERT INTO photo_uploads (url, vendor_id, created_at) VALUES (?, ?, ?)', [url, vendorId, new Date()]);

// Deletes an uploaded photo, unless something still shows it.
async function removeUnusedPhoto(url) {
  if (!url || !PHOTO_URL.test(url)) return;
  const used = await executeQuery(
    `SELECT 1 FROM products WHERE image_url = ? OR INSTR(more_photos, ?) > 0 UNION ALL SELECT 1 FROM mystery_boxes WHERE image_url = ?
     UNION ALL SELECT 1 FROM vendors WHERE logo_url = ? LIMIT 1`, [url, JSON.stringify(url), url, url]);
  if (!used.success || used.data.length) return;
  await executeQuery('DELETE FROM photo_uploads WHERE url = ?', [url]);
  removePhoto(url);
}

async function removeUnusedPhotos(urls) { for (const url of urls) await removeUnusedPhoto(url); }

// Uploads that never made it onto a product, such as a spreadsheet review that was closed.
async function removeAbandonedUploads(now = new Date()) {
  const before = new Date(now - UNUSED_HOURS * 3600000);
  const old = await executeQuery('SELECT url FROM photo_uploads WHERE created_at < ? LIMIT 1000', [before]);
  if (!old.success) return;
  for (const { url } of old.data) {
    await removeUnusedPhoto(url);
    // Still on a product, so it no longer needs remembering here.
    await executeQuery('DELETE FROM photo_uploads WHERE url = ?', [url]);
  }
}

module.exports = {
  MAX_PHOTOS, isImageUrl, photosOf, photoColumns, readPhotos, ownPhotos, photosError, rememberUpload, removeUnusedPhotos, removeAbandonedUploads
};
