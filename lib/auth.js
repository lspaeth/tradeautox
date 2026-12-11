const crypto = require('crypto');
const db = require('../db');
const { TERMS_VERSION } = require('./terms');

// Establish a brand-new session for an authenticated identity. Regenerating
// the session ID at every login defeats session fixation, and starting from
// an empty session means no identity from whoever used this browser before
// (dealer, employee, admin, or impersonation) can leak into the new one:
// the session ends up holding exactly the given identity fields, plus
// lastActivity and a fresh CSRF token (the old token belonged to the old
// session; lib/security's ensureCsrf would otherwise mint one next request,
// but setting it here keeps the session complete the moment it is saved).
// The session is saved before resolving so the redirect that follows can
// never race the store.
function establishSession(req, identity) {
  return new Promise((resolve, reject) => {
    if (!req.session || typeof req.session.regenerate !== 'function') {
      return reject(new Error('Session is not available'));
    }
    req.session.regenerate((err) => {
      if (err) return reject(err);
      // regenerate() should already hand back an empty session; clear
      // anything but the cookie anyway so "exactly these fields" holds
      // even if the store ever carries data across.
      for (const key of Object.keys(req.session)) {
        if (key !== 'cookie') delete req.session[key];
      }
      Object.assign(req.session, identity);
      req.session.lastActivity = Date.now();
      req.session._csrf = crypto.randomBytes(32).toString('hex');
      req.session.save((saveErr) => (saveErr ? reject(saveErr) : resolve()));
    });
  });
}

function currentDealer(req) {
  return req.session.dealerId ? db.getDealerById(req.session.dealerId) : null;
}

// The signed-in employee, if this session is an employee login (null for the
// owner — and for sessions created before employee logins existed).
function currentDealerUser(req) {
  return req.session.dealerUserId ? db.getDealerUserById(req.session.dealerUserId) : null;
}

// True when the session belongs to the dealership owner. Employee sessions
// carry dealerUserId; owner sessions never do (including sessions created
// before employee logins existed).
function isOwnerSession(req) {
  return !!req.session.dealerId && !req.session.dealerUserId;
}

function requireLogin(req, res, next) {
  if (!req.session.dealerId) return res.redirect('/login');
  next();
}

// Terms re-acceptance gate: a dealer whose recorded Terms version is older
// than the current one (or blank — everyone who joined before versioning)
// is sent to /terms/accept on their next page load. Only navigations are
// redirected — background fetches (auction poll, VIN decode) pass through
// and the next click catches the dealer. Exempt: the accept page itself,
// the login/signup/password flows, the public Terms/Privacy pages, and
// admin "view as dealer" sessions (the dealer is still prompted on their
// own next login; the admin isn't accepting for them).
function requireCurrentTerms(req, res, next) {
  if (!req.session || !req.session.dealerId) return next();
  if (req.session.impersonatingDealerId) return next();
  if (req.method !== 'GET') return next();
  const mode = String(req.headers['sec-fetch-mode'] || '');
  if (mode && mode !== 'navigate') return next();
  const p = req.path || '';
  if (p === '/terms/accept' || p === '/logout' || p === '/login' || p === '/signup' ||
      p === '/forgot-password' || p === '/change-password' || p === '/terms' ||
      p === '/privacy' || p === '/version' || p === '/ping') return next();
  const dealer = currentDealer(req);
  if (dealer && dealer.terms_version !== TERMS_VERSION) {
    return res.redirect('/terms/accept');
  }
  next();
}

// Membership statuses that grant board access. A past_due dealer (card
// failing, Stripe still retrying) keeps FULL access — they're flagged as a
// payment problem for the admin, not locked out. Access ends only when
// Stripe gives up and the membership flips to 'inactive'.
const BOARD_ACCESS_STATUSES = ['active', 'past_due'];

// Approved dealer with a live membership (active, or past_due-but-retrying).
function requireMember(req, res, next) {
  const dealer = currentDealer(req);
  if (!dealer) return res.redirect('/login');
  if (dealer.status !== 'approved' || !BOARD_ACCESS_STATUSES.includes(dealer.membership_status)) {
    return res.redirect('/dashboard');
  }
  req.dealer = dealer;
  next();
}

function requireAdmin(req, res, next) {
  if (!req.session.admin) return res.redirect('/admin/login');
  next();
}

// Per-employee access levels. 'sell' = list/upload/mark sold/post auctions
// only; 'buy' = buy/bid only; 'both' = everything employees can do.
// The owner and admin sessions are always 'both'.
const ACCESS_LEVELS = ['sell', 'buy', 'both'];
const ACCESS_LEVEL_LABELS = { sell: 'Sell only', buy: 'Buy only', both: 'Sell + buy' };

function isValidAccessLevel(v) { return ACCESS_LEVELS.includes(v); }

function accessLevelLabel(level) {
  return ACCESS_LEVEL_LABELS[level] || ACCESS_LEVEL_LABELS.both;
}

// The access level of the current session. Re-read from the DB on every
// call, so when the owner changes an employee's level it applies on their
// very next request — no session juggling. Owner sessions (and sessions
// created before access levels existed) are 'both'.
function accessLevel(req) {
  if (!req.session.dealerUserId) return 'both';
  const user = currentDealerUser(req);
  if (!user || !user.active || user.dealer_id !== req.session.dealerId) return 'none';
  return isValidAccessLevel(user.access_level) ? user.access_level : 'none';
}

// Per-request session revalidation: removed admins and deactivated
// employees lose access on their next request, not at session expiry.
function revalidateSession(req, res, next) {
  if (!req.session) return next();
  if (req.session.admin) {
    const email = String(req.session.admin_email || '').toLowerCase();
    const envEmail = String(process.env.ADMIN_EMAIL || '').toLowerCase();
    if (!email || (email !== envEmail && !db.getAdminByEmail(email))) {
      return req.session.destroy(() => res.redirect('/admin/login'));
    }
  }
  if (req.session.dealerId) {
    const dealer = db.getDealerById(req.session.dealerId);
    if (!dealer) return req.session.destroy(() => res.redirect('/login'));
    if (req.session.dealerUserId) {
      const u = db.getDealerUserById(req.session.dealerUserId);
      if (!u || !u.active || u.dealer_id !== dealer.id || !dealer.employee_logins_enabled) {
        return req.session.destroy(() => res.redirect('/login'));
      }
    }
  }
  next();
}

// Admin view-as is a view: no trading, billing, terms, or settings writes.
function impersonationReadOnly(req, res, next) {
  if (req.session && req.session.impersonatingDealerId && req.method === 'POST' && req.path !== '/admin/impersonate/exit') {
    return res.status(403).send('View-as mode is read-only. Exit view to make changes.');
  }
  next();
}

// Temporary passwords must actually be changed before anything else.
function requirePasswordChange(req, res, next) {
  if (!req.session || !req.session.dealerId || req.session.impersonatingDealerId) return next();
  if (['/change-password','/logout','/ping','/version'].includes(req.path) || req.path.startsWith('/uploads/')) return next();
  let must = false;
  if (req.session.dealerUserId) { const u = db.getDealerUserById(req.session.dealerUserId); must = !!(u && u.must_change_password); }
  else { const d = db.getDealerById(req.session.dealerId); must = !!(d && d.must_change_password); }
  if (must) return res.redirect('/change-password?notice=' + encodeURIComponent('You are using a temporary password. Please set a new one.'));
  next();
}

function canSell(req) { return ['sell','both'].includes(accessLevel(req)); }
function canBuy(req) { return ['buy','both'].includes(accessLevel(req)); }

// Sell-side guard: listing create/edit, photo upload, mark sold, auction
// post/accept/cancel. Buy-only employees get a plain-language error.
function requireSell(req, res, next) {
  if (!req.session.dealerId) return res.redirect('/login');
  if (!canSell(req)) {
    return res.redirect('/dashboard?error=' + encodeURIComponent('Your login is buy-only — selling actions are switched off for you. Ask the dealership owner to change your access level.'));
  }
  next();
}

// Buy-side guard: purchase intents and auction bids. Sell-only employees
// get a plain-language error.
function requireBuy(req, res, next) {
  if (!req.session.dealerId) return res.redirect('/login');
  if (!canBuy(req)) {
    return res.redirect('/dashboard?error=' + encodeURIComponent('Your login is sell-only — buying and bidding are switched off for you. Ask the dealership owner to change your access level.'));
  }
  next();
}

// Owner-only: billing, employee management, dealership profile edits.
// Employees trade (list, buy, bid, mark sold) but never touch these.
function requireOwner(req, res, next) {
  const dealer = currentDealer(req);
  if (!dealer) return res.redirect('/login');
  if (!isOwnerSession(req)) {
    return res.redirect('/dashboard?error=' + encodeURIComponent('Only the dealership owner can do that.'));
  }
  req.dealer = dealer;
  next();
}

// Approved dealer with an active paid membership, or the admin (for demos/support).
function requireMemberOrAdmin(req, res, next) {
  if (req.session.admin) return next();
  return requireMember(req, res, next);
}

module.exports = { establishSession, currentDealer, currentDealerUser, isOwnerSession, requireLogin, requireCurrentTerms, requireMember, requireAdmin, requireOwner, requireMemberOrAdmin, BOARD_ACCESS_STATUSES, ACCESS_LEVELS, isValidAccessLevel, accessLevel, accessLevelLabel, canSell, canBuy, requireSell, requireBuy, revalidateSession, impersonationReadOnly, requirePasswordChange };
