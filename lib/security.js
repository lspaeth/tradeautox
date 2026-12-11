// Shared security helpers: headers, CSRF, small in-memory rate limits,
// and content sniffing for uploaded documents/photos that are not
// re-encoded by Sharp (license photos and verification reports).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  // Conservative CSP: block framing/plugins/base hijacking without breaking
  // the existing inline scripts, camera scanners, fonts, or Stripe redirects.
  // A strict script CSP needs nonce refactoring + scanner testing (held).
  if (!req.path.startsWith('/uploads/')) {
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
  }
  if (process.env.NODE_ENV === 'production' || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_GIT_COMMIT_SHA) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}

function ensureCsrf(req, res, next) {
  if (req.session) {
    if (!req.session._csrf) req.session._csrf = crypto.randomBytes(32).toString('hex');
    res.locals.csrfToken = req.session._csrf;
  }
  next();
}

function tokenOk(req) {
  const expected = req.session && req.session._csrf;
  const got = (req.body && req.body._csrf) || req.get('x-csrf-token') || '';
  if (!expected || typeof got !== 'string' || got.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

function originOk(req) {
  const origin = req.get('origin');
  if (!origin) return true; // non-browser clients still need the token
  try { return new URL(origin).host === req.get('host'); } catch { return false; }
}

function rejectCsrf(res) {
  return res.status(403).send('Your session expired or the form was stale. Go back, refresh the page, and try again.');
}

// Global CSRF for urlencoded/JSON POSTs. Multipart bodies are not parsed yet,
// so those routes call csrfAfterUpload() inside the multer callback; the
// Origin check here still runs before multer writes anything.
function csrfProtection(req, res, next) {
  if (req.method !== 'POST') return next();
  if (!originOk(req)) return rejectCsrf(res);
  if ((req.get('content-type') || '').includes('multipart/form-data')) return next();
  if (!tokenOk(req)) return rejectCsrf(res);
  next();
}

function cleanupUploads(req) {
  const files = [];
  if (req.file) files.push(req.file);
  if (req.files) for (const v of Object.values(req.files)) files.push(...(Array.isArray(v) ? v : [v]));
  for (const f of files) if (f && f.path) fs.unlink(f.path, () => {});
}

// Returns true if the request may proceed. On failure it deletes uploaded
// files and sends the 403 itself.
function csrfAfterUpload(req, res) {
  if (tokenOk(req)) return true;
  cleanupUploads(req);
  rejectCsrf(res);
  return false;
}

// Small fixed-window limiter (single Railway process). Keyed by IP.
function rateLimit({ windowMs = 15 * 60 * 1000, max = 30 } = {}) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    let e = hits.get(key);
    if (!e || now - e.start >= windowMs) { e = { start: now, n: 0 }; hits.set(key, e); }
    e.n += 1;
    if (hits.size > 10000) for (const [k, v] of hits) if (now - v.start >= windowMs) hits.delete(k);
    if (e.n > max) return res.status(429).send('Too many requests. Please wait a few minutes and try again.');
    next();
  };
}

// Magic-byte sniffing. Returns {ext, type} or null. SVG/HTML never pass.
function sniffBuffer(b) {
  if (!b || b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: '.jpg', type: 'image/jpeg' };
  if (b.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))) return { ext: '.png', type: 'image/png' };
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return { ext: '.webp', type: 'image/webp' };
  if (b.subarray(0, 6).toString() === 'GIF87a' || b.subarray(0, 6).toString() === 'GIF89a') return { ext: '.gif', type: 'image/gif' };
  if (b.subarray(4, 8).toString() === 'ftyp' && /^(heic|heix|hevc|mif1|msf1|heim|heis)/.test(b.subarray(8, 12).toString())) return { ext: '.heic', type: 'image/heic' };
  if (b.subarray(0, 5).toString() === '%PDF-') return { ext: '.pdf', type: 'application/pdf' };
  return null;
}

function sniffFile(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const b = Buffer.alloc(16);
    const n = fs.readSync(fd, b, 0, 16, 0);
    fs.closeSync(fd);
    return sniffBuffer(b.subarray(0, n));
  } catch { return null; }
}

// Validate a multer disk file by content and rename it with a server-chosen
// extension. Returns true on success; deletes the file and returns false
// otherwise.
function validateDocument(file, { pdf = false } = {}) {
  if (!file) return true;
  const kind = sniffFile(file.path);
  if (!kind || (kind.ext === '.pdf' && !pdf)) { fs.unlink(file.path, () => {}); return false; }
  const stem = path.basename(file.filename, path.extname(file.filename));
  const name = stem + kind.ext;
  const dest = path.join(path.dirname(file.path), name);
  if (dest !== file.path) fs.renameSync(file.path, dest);
  file.filename = name; file.path = dest; file.mimetype = kind.type;
  return true;
}

module.exports = { securityHeaders, ensureCsrf, csrfProtection, csrfAfterUpload, cleanupUploads, rateLimit, sniffFile, validateDocument };
