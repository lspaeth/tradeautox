require('dotenv').config();
const express = require('express');
const session = require('express-session');
const path = require('path');
const fs = require('fs');

const db = require('./db'); // initializes schema
const billing = require('./routes/billing');
const { idleTimeout, IDLE_TIMEOUT_MS } = require('./lib/idle');
const { requireCurrentTerms, revalidateSession, requirePasswordChange, impersonationReadOnly, BOARD_ACCESS_STATUSES } = require('./lib/auth');
const { securityHeaders, ensureCsrf, csrfProtection, sniffFile, noStoreDynamic } = require('./lib/security');
const { SqliteSessionStore, sessionSecret } = require('./lib/sessions');

const app = express();
app.disable('x-powered-by');
app.disable('etag'); // dynamic HTML carries session CSRF tokens; never revalidate from cache
app.set('trust proxy', 1); // Railway single proxy hop
app.use(securityHeaders);
const PORT = process.env.PORT || 3000;

// Uploads directory (gitignored; on Railway this lives on the persistent volume via DATA_DIR)
const dataDir = process.env.DATA_DIR || __dirname;
const uploadsDir = path.join(dataDir, 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

// Stripe webhook MUST come before express.json() — signature verification needs the raw body
app.post('/webhooks/stripe', express.raw({ type: 'application/json' }), billing.handleWebhook);

app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Build stamp, visible in the footer on every page and via /version, so a live
// deploy is verifiable instead of guessed at. Railway injects the commit SHA.
app.locals.buildCommit = (process.env.RAILWAY_GIT_COMMIT_SHA || '').slice(0, 7) || 'unknown';

app.use(session({
  secret: sessionSecret(),
  store: new SqliteSessionStore(),
  name: 'tax_sid', // new name: dodges any stale/duplicated connect.sid cookies on phones
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 7 * 24 * 60 * 60 * 1000, httpOnly: true, sameSite: 'lax', secure: !!(process.env.NODE_ENV === 'production' || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_GIT_COMMIT_SHA) },
}));

// Idle auto-logout: 10 minutes with no activity ends the session (the
// browser timer in the footer enforces the same limit visibly).
app.use(idleTimeout);
app.use(revalidateSession);
app.use(ensureCsrf);
app.use(csrfProtection);
app.use(impersonationReadOnly);
app.use(requirePasswordChange);

// Uploads: vehicle photos stay public (public listings need them), but
// license photos are admin-only and verification reports follow listing
// access. Content is sniffed on the way out too, so a legacy disguised
// HTML/SVG upload can never execute on this origin.
app.use('/uploads', (req, res, next) => {
  const name = path.basename(decodeURIComponent(req.path));
  const prot = db.getProtectedUpload('/uploads/' + name);
  if (!prot) return next();
  const dealer = req.session.dealerId ? db.getDealerById(req.session.dealerId) : null;
  const isMember = dealer && dealer.status === 'approved' && BOARD_ACCESS_STATUSES.includes(dealer.membership_status);
  let ok = false;
  if (prot.kind === 'license') ok = !!req.session.admin;
  else ok = !!req.session.admin || (dealer && dealer.id === prot.dealer_id) ||
    (isMember && prot.status === 'active' && prot.dealer_status === 'approved' && BOARD_ACCESS_STATUSES.includes(prot.membership_status));
  if (!ok) return res.status(404).send('Not found');
  const filePath = path.join(uploadsDir, name);
  const kind = sniffFile(filePath);
  if (!kind) return res.status(404).send('Not found');
  res.setHeader('Content-Type', kind.type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', 'sandbox');
  res.setHeader('Cache-Control', 'private, no-store');
  if (kind.ext === '.pdf') res.setHeader('Content-Disposition', 'attachment');
  return res.sendFile(filePath);
}, express.static(uploadsDir, { setHeaders: (res) => { res.setHeader('X-Content-Type-Options','nosniff'); res.setHeader('Content-Security-Policy','sandbox'); } }));

app.use(noStoreDynamic);

// Terms re-acceptance: dealers on an old Terms version are sent to accept
// the current ones on their next page load.
app.use(requireCurrentTerms);

// Make auth state available to all views
app.use((req, res, next) => {
  res.locals.currentDealer = req.session.dealerId ? db.getDealerById(req.session.dealerId) : null;
  res.locals.isAdmin = !!req.session.admin;
  // Idle auto-logout limit, so the footer timer uses the same number as
  // the server-side enforcement in lib/idle.js.
  res.locals.idleTimeoutMs = IDLE_TIMEOUT_MS;
  // Employee access level (owner/admin = both). Views hide the buttons the
  // session can't use; the server-side guards in lib/auth are the real check.
  const { canSell, canBuy } = require('./lib/auth');
  res.locals.canSell = canSell(req);
  res.locals.canBuy = canBuy(req);
  // Admin "view as dealer" impersonation: the dealer whose eyes we're seeing through.
  const impId = req.session.impersonatingDealerId;
  res.locals.impersonating = (impId && req.session.dealerId === impId) ? db.getDealerById(impId) : null;
  res.locals.fmtMoney = (n) => '$' + Number(n || 0).toLocaleString('en-US');
  next();
});

app.use('/', require('./routes/site'));
app.use('/', require('./routes/public'));
app.use('/', require('./routes/auth'));
app.use('/dashboard', require('./routes/dashboard'));
app.use('/settings', require('./routes/settings'));
app.use('/wants', require('./routes/wants'));
app.use('/listings', require('./routes/listings'));
app.use('/auctions', require('./routes/auctions'));
app.use('/admin', require('./routes/admin'));
app.use('/billing', billing.billingRouter);

app.use((req, res) => res.status(404).render('404'));

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).send('Something went wrong. Please try again.');
});

app.listen(PORT, () => {
  console.log(`TradeAutoX listening on http://localhost:${PORT}`);
  // Demo dealers (demo@ + demo1@ for Mike) exist from the first boot after deploy.
  db.ensureDemoDealer().catch((e) => console.error('ensureDemoDealer failed:', e.message));
});
