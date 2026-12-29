const Database = require('better-sqlite3');
const path = require('path');
const { TERMS_VERSION } = require('./lib/terms');

const dbPath = process.env.DB_PATH || path.join(process.env.DATA_DIR || __dirname, 'tradeautox.db');
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS dealers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dealership_name TEXT NOT NULL,
  contact_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  phone TEXT,
  license_number TEXT NOT NULL,
  license_photo_path TEXT,
  ein TEXT,                    -- federal EIN, collected at signup (AuctionACCESS-style verification)
  legal_name TEXT,             -- legal business name
  dba TEXT,                    -- doing-business-as name; NULL = same as legal name
  company_type TEXT,           -- Sole Proprietor | Corporation | Partnership | LLC
  auction_access_id TEXT,      -- optional AuctionACCESS member number (supporting evidence only; never verified against AutoTec — no public API)
  status TEXT NOT NULL DEFAULT 'pending',            -- pending | approved | rejected
  membership_status TEXT NOT NULL DEFAULT 'none',    -- none | active | past_due | inactive
  employee_logins_enabled INTEGER NOT NULL DEFAULT 0, -- owner toggle: employee logins on/off
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  terms_accepted_at TEXT,                       -- ISO timestamp of Terms acceptance at signup
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS listings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dealer_id INTEGER NOT NULL REFERENCES dealers(id) ON DELETE CASCADE,
  make TEXT NOT NULL,
  model TEXT NOT NULL,
  year INTEGER NOT NULL,
  vin TEXT,
  mileage INTEGER,
  price INTEGER NOT NULL,                            -- whole USD
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active',             -- active | draft | sold | removed
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS listing_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  category TEXT -- 'exterior' | 'interior'; NULL = uncategorized (bulk ZIP photos, pre-rule photos)
);

-- One row per Buy click: buyer, payment method, when. The listing stays
-- active until the seller marks it sold; this row drives "Sale pending".
CREATE TABLE IF NOT EXISTS purchase_intents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  buyer_dealer_id INTEGER NOT NULL REFERENCES dealers(id) ON DELETE CASCADE,
  method TEXT NOT NULL, -- wire | check
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS password_resets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dealer_id INTEGER NOT NULL REFERENCES dealers(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  used_at TEXT
);

CREATE TABLE IF NOT EXISTS auctions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dealer_id INTEGER NOT NULL REFERENCES dealers(id) ON DELETE CASCADE,  -- seller
  make TEXT NOT NULL,
  model TEXT NOT NULL,
  year INTEGER NOT NULL,
  vin TEXT,
  mileage INTEGER,
  trim TEXT,
  body_style TEXT,
  drivetrain TEXT,
  engine TEXT,
  transmission TEXT,
  fuel TEXT,
  doors TEXT,
  description TEXT,
  target_price INTEGER,                        -- the number the seller needs (seller-only)
  radius INTEGER NOT NULL DEFAULT 50,          -- alert radius in miles
  ends_at TEXT NOT NULL,                       -- ISO timestamp
  status TEXT NOT NULL DEFAULT 'live',         -- live | accepted | ended | cancelled
  winner_bid_id INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auction_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  auction_id INTEGER NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  category TEXT -- 'exterior' | 'interior'; NULL = uncategorized (pre-rule photos)
);

-- Dealer employee logins. The owner keeps logging in via the dealers table
-- exactly as before; employees live here, one row per person, and always
-- act as their dealership (session dealerId is the org). Emails are unique
-- across dealers + dealer_users so a login can never be ambiguous.
CREATE TABLE IF NOT EXISTS dealer_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dealer_id INTEGER NOT NULL REFERENCES dealers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',           -- 'user' (employees); owners stay in dealers
  access_level TEXT NOT NULL DEFAULT 'both',   -- 'sell' | 'buy' | 'both': what this employee may do
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS auction_bids (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  auction_id INTEGER NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
  dealer_id INTEGER NOT NULL REFERENCES dealers(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,                     -- whole USD
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dealer_id INTEGER NOT NULL REFERENCES dealers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                          -- auction_alert | auction_won | auction_sold | auction_outbid
  ref_id INTEGER,                              -- auction id
  message TEXT NOT NULL,
  created_at TEXT NOT NULL,
  read_at TEXT
);

-- Trade partners: one-sided follow (v1, no mutual acceptance). A dealer
-- saves the dealers they trade with regularly and can filter the board to
-- just those partners' inventory.
CREATE TABLE IF NOT EXISTS trade_partners (
  dealer_id INTEGER NOT NULL REFERENCES dealers(id) ON DELETE CASCADE,
  partner_id INTEGER NOT NULL REFERENCES dealers(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (dealer_id, partner_id)
);

-- Wants (wish list, v1): a dealer saves a search — make, model, year range,
-- price range, mileage range, radius around their own ZIP — and gets pinged
-- when a matching listing goes live. Wants are private: only the owning
-- dealer ever sees them (no board display, no admin list in v1).
CREATE TABLE IF NOT EXISTS wants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dealer_id INTEGER NOT NULL REFERENCES dealers(id) ON DELETE CASCADE,
  make TEXT NOT NULL,
  model TEXT,
  year_min INTEGER,
  year_max INTEGER,
  min_price INTEGER, -- NULL = no floor
  max_price INTEGER,
  mileage_min INTEGER, -- NULL = no floor
  mileage_max INTEGER, -- NULL = no ceiling
  radius_miles INTEGER, -- NULL = anywhere
  colors TEXT, -- comma-separated choices; NULL/empty = any color
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Referrals: one row per referred dealer. The referrer earns one free
-- month ($599 credit) when the referred dealer completes the 30-day trial
-- and their first charge succeeds. status: 'pending' (not paid yet) |
-- 'earned' (free month granted via Stripe) | 'pending_grant' (referred
-- dealer paid but the referrer had no Stripe customer to credit — needs
-- admin attention). UNIQUE on referred_dealer_id: a dealer can earn a
-- referrer at most one free month, and the grant is recorded exactly once.
CREATE TABLE IF NOT EXISTS referrals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  referrer_dealer_id INTEGER NOT NULL REFERENCES dealers(id) ON DELETE CASCADE,
  referred_dealer_id INTEGER NOT NULL REFERENCES dealers(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',
  stripe_balance_transaction_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  granted_at TEXT,
  UNIQUE (referred_dealer_id)
);

-- Extra admin logins. The owner stays on ADMIN_EMAIL/ADMIN_PASSWORD env vars;
-- these rows are for additional people (added via invite link), each with
-- their own credentials so access can be granted and revoked individually.
CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One-time admin invite links. A link is valid until used or 7 days pass.
CREATE TABLE IF NOT EXISTS admin_invites (
  token TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_by_email TEXT
);

-- Failed-login tracking for the lockout: 5 wrong tries = a 15-minute lock.
-- One row per (email, kind); a successful login clears the row.
CREATE TABLE IF NOT EXISTS login_attempts (
  email TEXT NOT NULL,
  kind TEXT NOT NULL, -- 'dealer' | 'admin'
  attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (email, kind)
);

-- Audit trail: logins (good and bad), password changes, terms acceptances,
-- and admin actions. Append-only — nothing in the app edits a row.
CREATE TABLE IF NOT EXISTS activity_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  kind TEXT NOT NULL,
  dealer_id INTEGER,
  admin_email TEXT,
  email TEXT,
  detail TEXT
);
`);

// Best-effort migration for databases created before terms_accepted_at existed.
try {
  db.exec(`ALTER TABLE dealers ADD COLUMN terms_accepted_at TEXT`);
} catch (e) {
  if (!/duplicate column name/i.test(String(e.message))) throw e;
}

// Best-effort migration for databases created before verification_report existed.
try {
  db.exec(`ALTER TABLE listings ADD COLUMN verification_report TEXT`);
} catch (e) {
  if (!/duplicate column name/i.test(String(e.message))) throw e;
}

// Best-effort migration for databases created before must_change_password existed.
try {
  db.exec(`ALTER TABLE dealers ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0`);
} catch (e) {
  if (!/duplicate column name/i.test(String(e.message))) throw e;
}

// Best-effort migrations for VIN-decoded spec columns on listings.
for (const col of ['trim', 'body_style', 'drivetrain', 'engine', 'transmission', 'fuel', 'doors']) {
  try {
    db.exec(`ALTER TABLE listings ADD COLUMN ${col} TEXT`);
  } catch (e) {
    if (!/duplicate column name/i.test(String(e.message))) throw e;
  }
}

// Best-effort migration: dealership ZIP (powers radius search + live auction alerts).
try {
  db.exec(`ALTER TABLE dealers ADD COLUMN zip TEXT`);
} catch (e) {
  if (!/duplicate column name/i.test(String(e.message))) throw e;
}

// Best-effort migration: dealership street address (deal sheet emails list the
// address, phone, and point of contact for both buyer and seller).
for (const col of ['address', 'city', 'state']) {
  try {
    db.exec(`ALTER TABLE dealers ADD COLUMN ${col} TEXT`);
  } catch (e) {
    if (!/duplicate column name/i.test(String(e.message))) throw e;
  }
}

// Best-effort migrations: color + title status on listings (bulk import columns).
for (const col of ['color', 'title_status']) {
  try {
    db.exec(`ALTER TABLE listings ADD COLUMN ${col} TEXT`);
  } catch (e) {
    if (!/duplicate column name/i.test(String(e.message))) throw e;
  }
}

// Best-effort migration: listing lane — 'standard' or 'retail_old_age'
// (the Retail Old Age fixed-price lane, chosen by the seller in a dropdown
// when listing; Dec 5, 2026).
try {
  db.exec(`ALTER TABLE listings ADD COLUMN lane TEXT NOT NULL DEFAULT 'standard'`);
} catch (e) {
  if (!/duplicate column name/i.test(String(e.message))) throw e;
}

// Best-effort migrations: min price + mileage range on wants (Dec 7, 2026).
// Blank stays NULL = no bound, so existing wants match exactly as before.
for (const col of ['min_price INTEGER', 'mileage_min INTEGER', 'mileage_max INTEGER']) {
  try {
    db.exec(`ALTER TABLE wants ADD COLUMN ${col}`);
  } catch (e) {
    if (!/duplicate column name/i.test(String(e.message))) throw e;
  }
}

// Best-effort migration: color choices on wants (Dec 7, 2026). Comma-separated
// list; NULL/empty = any color, so existing wants match exactly as before.
try {
  db.exec(`ALTER TABLE wants ADD COLUMN trim TEXT`);
} catch (e) {
  if (!/duplicate column name/i.test(String(e.message))) throw e;
}
try {
  db.exec(`ALTER TABLE wants ADD COLUMN colors TEXT`);
} catch (e) {
  if (!/duplicate column name/i.test(String(e.message))) throw e;
}

// Best-effort migrations: driver's-license scan check at signup. Only the
// barcode's extracted text fields + computed check results are stored — the
// license image itself is decoded in the applicant's browser and never
// uploaded. dl_scanned_at NULL means the applicant did not scan.
for (const col of [
  'dl_scanned_at TEXT', 'dl_name TEXT', 'dl_dob TEXT', 'dl_expires TEXT',
  'dl_number TEXT', 'dl_address TEXT', 'dl_city TEXT', 'dl_state TEXT',
  'dl_zip TEXT', 'dl_name_match TEXT', 'dl_expired INTEGER',
]) {
  try {
    db.exec(`ALTER TABLE dealers ADD COLUMN ${col}`);
  } catch (e) {
    if (!/duplicate column name/i.test(String(e.message))) throw e;
  }
}

// Best-effort migration: AuctionACCESS-style business verification fields
// (EIN, legal name, DBA, company type, AuctionACCESS ID) collected at
// signup. Nullable: existing dealers are grandfathered and never have to
// re-submit anything.
for (const col of ['ein TEXT', 'legal_name TEXT', 'dba TEXT', 'company_type TEXT', 'auction_access_id TEXT']) {
  try {
    db.exec(`ALTER TABLE dealers ADD COLUMN ${col}`);
  } catch (e) {
    if (!/duplicate column name/i.test(String(e.message))) throw e;
  }
}

// Best-effort migration: dealer type at signup ("franchise" | "other").
// Nullable: existing dealers are grandfathered and never have to re-submit.
try {
  db.exec(`ALTER TABLE dealers ADD COLUMN dealer_type TEXT`);
} catch (e) {
  if (!/duplicate column name/i.test(String(e.message))) throw e;
}

// Best-effort migration: who referred this dealer (referrer's dealers.id).
// Nullable: dealers who signed up without a referral link, and all existing
// dealers, have NULL here. The referrals table is the reward-tracking
// record; this column is the denormalized link on the dealer record.
try {
  db.exec(`ALTER TABLE dealers ADD COLUMN referred_by_dealer_id INTEGER`);
} catch (e) {
  if (!/duplicate column name/i.test(String(e.message))) throw e;
}

// Best-effort migration: sequential member number ("ID" in the UI). Assigned
// at approval in chronological order starting at 1001; a number is never
// reused. SQLite can't add a UNIQUE column via ALTER TABLE, so the column
// goes on plain and uniqueness is enforced by the index below (NULLs —
// dealers not yet numbered — are allowed to repeat).
try {
  db.exec(`ALTER TABLE dealers ADD COLUMN member_number INTEGER`);
} catch (e) {
  if (!/duplicate column name/i.test(String(e.message))) throw e;
}
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_dealers_member_number ON dealers(member_number)`);

// Best-effort migrations: dealer employee logins (owner toggle + users table
// columns) and photo categories (exterior/interior) for the 15–20 photo rule.
try {
  db.exec(`ALTER TABLE dealers ADD COLUMN employee_logins_enabled INTEGER NOT NULL DEFAULT 0`);
} catch (e) {
  if (!/duplicate column name/i.test(String(e.message))) throw e;
}
// Best-effort migration: buyer opt-in for "live auction started" alerts.
// 0 = opted out (the default — a dealer only gets the broadcast alert when
// they switch it on); 1 = opted in. Transactional notices (outbid, won,
// sold) are never gated by this.
try {
  db.exec(`ALTER TABLE dealers ADD COLUMN notify_live_auctions INTEGER NOT NULL DEFAULT 0`);
} catch (e) {
  if (!/duplicate column name/i.test(String(e.message))) throw e;
}
// Per-employee access levels (sell / buy / both). Existing employees keep
// 'both' — exactly what they could do before.
try {
  db.exec(`ALTER TABLE dealer_users ADD COLUMN access_level TEXT NOT NULL DEFAULT 'both'`);
} catch (e) {
  if (!/duplicate column name/i.test(String(e.message))) throw e;
}
try {
  db.exec(`ALTER TABLE listing_photos ADD COLUMN category TEXT`);
} catch (e) {
  if (!/duplicate column name/i.test(String(e.message))) throw e;
}
try {
  db.exec(`ALTER TABLE auction_photos ADD COLUMN category TEXT`);
} catch (e) {
  if (!/duplicate column name/i.test(String(e.message))) throw e;
}

// Best-effort migrations: terms version + email verification on dealers.
// terms_version NULL means "accepted an older version" — the dealer is
// asked to accept the current Terms on their next login.
for (const col of ['terms_version TEXT', 'email_verify_token TEXT', 'email_verify_expires TEXT']) {
  try {
    db.exec(`ALTER TABLE dealers ADD COLUMN ${col}`);
  } catch (e) {
    if (!/duplicate column name/i.test(String(e.message))) throw e;
  }
}
try {
  db.exec(`ALTER TABLE dealers ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0`);
  // Column is new: every dealer on file passed manual approval, so their
  // emails are known-good — grandfather them as verified. (This UPDATE
  // runs only in the same boot that added the column, so new signups
  // after this stay unverified until they click their link.)
  db.exec(`UPDATE dealers SET email_verified = 1`);
} catch (e) {
  if (!/duplicate column name/i.test(String(e.message))) throw e;
}

// Best-effort migrations: stale-listing tracking on listings.
// stale_nudged_at = when the "still available?" nudge went out;
// last_confirmed_at = when the seller last confirmed the car is still there.
for (const col of ['stale_nudged_at TEXT', 'last_confirmed_at TEXT']) {
  try {
    db.exec(`ALTER TABLE listings ADD COLUMN ${col}`);
  } catch (e) {
    if (!/duplicate column name/i.test(String(e.message))) throw e;
  }
}

// ---- dealers ----
const createDealer = (d) => db.prepare(`
  INSERT INTO dealers (dealership_name, contact_name, email, password_hash, phone, license_number, license_photo_path, terms_accepted_at, terms_version, email_verified, email_verify_token, email_verify_expires, zip,
    address, city, state, dealer_type, referred_by_dealer_id,
    ein, legal_name, dba, company_type, auction_access_id,
    dl_scanned_at, dl_name, dl_dob, dl_expires, dl_number, dl_address, dl_city, dl_state, dl_zip, dl_name_match, dl_expired)
  VALUES (@dealership_name, @contact_name, @email, @password_hash, @phone, @license_number, @license_photo_path, @terms_accepted_at, @terms_version, @email_verified, @email_verify_token, @email_verify_expires, @zip,
    @address, @city, @state, @dealer_type, @referred_by_dealer_id,
    @ein, @legal_name, @dba, @company_type, @auction_access_id,
    @dl_scanned_at, @dl_name, @dl_dob, @dl_expires, @dl_number, @dl_address, @dl_city, @dl_state, @dl_zip, @dl_name_match, @dl_expired)
`).run({
  zip: null, address: null, city: null, state: null, dealer_type: null, referred_by_dealer_id: null,
  ein: null, legal_name: null, dba: null, company_type: null, auction_access_id: null,
  dl_scanned_at: null, dl_name: null, dl_dob: null, dl_expires: null,
  dl_number: null, dl_address: null, dl_city: null, dl_state: null,
  dl_zip: null, dl_name_match: null, dl_expired: null,
  terms_version: null, email_verified: 0, email_verify_token: null, email_verify_expires: null,
  ...d,
});

const setDealerZip = (id, zip) =>
  db.prepare(`UPDATE dealers SET zip = ? WHERE id = ?`).run(zip || null, id);

const setDealerAddress = (id, { address, city, state }) =>
  db.prepare(`UPDATE dealers SET address = ?, city = ?, state = ? WHERE id = ?`)
    .run(address || null, city || null, state || null, id);

const getDealerByEmail = (email) => db.prepare(`SELECT * FROM dealers WHERE email = ?`).get(email);
const getDealerById = (id) => db.prepare(`SELECT * FROM dealers WHERE id = ?`).get(id);
const getDealerByStripeCustomer = (cid) => db.prepare(`SELECT * FROM dealers WHERE stripe_customer_id = ?`).get(cid);

const setDealerStatus = (id, status) =>
  db.prepare(`UPDATE dealers SET status = ? WHERE id = ?`).run(status, id);

const setStripeCustomer = (id, customerId) =>
  db.prepare(`UPDATE dealers SET stripe_customer_id = ? WHERE id = ?`).run(customerId, id);

const setMembership = (id, membershipStatus, subscriptionId = null) =>
  db.prepare(`UPDATE dealers SET membership_status = ?, stripe_subscription_id = COALESCE(?, stripe_subscription_id) WHERE id = ?`)
    .run(membershipStatus, subscriptionId, id);

const listDealersByStatus = (status) =>
  db.prepare(`SELECT * FROM dealers WHERE status = ? ORDER BY created_at DESC`).all(status);
const listAllDealers = () =>
  db.prepare(`SELECT * FROM dealers ORDER BY created_at DESC`).all();

// ---- member numbers ("ID" in the UI) ----
// Assigned at approval, chronological, starting at 1001, never reused.
// Idempotent: only assigns when the dealer has no number yet, so calling it
// twice (approve + reactivate, re-approvals) can never burn or move a number.
const assignMemberNumber = (dealerId) =>
  db.prepare(`
    UPDATE dealers
    SET member_number = (SELECT COALESCE(MAX(member_number), 1000) + 1 FROM dealers)
    WHERE id = ? AND member_number IS NULL
  `).run(dealerId);

const getDealerByMemberNumber = (n) =>
  db.prepare(`SELECT * FROM dealers WHERE member_number = ?`).get(Number(n));

// Backfill: every non-rejected dealer without a number gets one, oldest
// (lowest id) first, so existing dealers number up in onboarding order.
function backfillMemberNumbers() {
  const rows = db.prepare(
    `SELECT id FROM dealers WHERE status != 'rejected' AND member_number IS NULL ORDER BY id ASC`
  ).all();
  for (const r of rows) assignMemberNumber(r.id);
}
backfillMemberNumbers();

// ---- referrals ----
// One row per referred dealer; UNIQUE(referred_dealer_id) means a dealer can
// earn a referrer at most one free month. INSERT OR IGNORE keeps a double
// submit (or a retry) from ever creating a second row.
const createReferral = (referrerDealerId, referredDealerId) =>
  db.prepare(`INSERT OR IGNORE INTO referrals (referrer_dealer_id, referred_dealer_id, status) VALUES (?, ?, 'pending')`)
    .run(referrerDealerId, referredDealerId);

const getReferralByReferred = (referredDealerId) =>
  db.prepare(`SELECT * FROM referrals WHERE referred_dealer_id = ?`).get(referredDealerId);

// A referrer's own referrals, newest first, with the referred dealer's name.
const listReferralsByReferrer = (referrerDealerId) =>
  db.prepare(`
    SELECT r.*, d.dealership_name AS referred_name, d.member_number AS referred_number,
      d.status AS referred_status, d.membership_status AS referred_membership
    FROM referrals r JOIN dealers d ON d.id = r.referred_dealer_id
    WHERE r.referrer_dealer_id = ? ORDER BY r.created_at DESC
  `).all(referrerDealerId);

// Every referral, for the admin panel: who referred whom, reward state.
const listAllReferrals = () =>
  db.prepare(`
    SELECT r.*,
      ref.dealership_name AS referrer_name, ref.member_number AS referrer_number,
      d.dealership_name AS referred_name, d.member_number AS referred_number,
      d.status AS referred_status, d.membership_status AS referred_membership
    FROM referrals r
    JOIN dealers ref ON ref.id = r.referrer_dealer_id
    JOIN dealers d ON d.id = r.referred_dealer_id
    ORDER BY r.created_at DESC
  `).all();

// Claim the reward exactly once: only a 'pending' row flips to 'earned'.
// Returns true only when this call made the flip, so a retried webhook (or
// a race) can never grant the same free month twice.
const markReferralEarned = (id, balanceTransactionId) =>
  db.prepare(`
    UPDATE referrals SET status = 'earned', stripe_balance_transaction_id = ?, granted_at = datetime('now')
    WHERE id = ? AND status = 'pending'
  `).run(balanceTransactionId, id).changes > 0;

// The referred dealer paid, but the referrer has no Stripe customer to
// credit (never checked out). The reward stays visible in admin as needing
// attention instead of silently vanishing.
const markReferralPendingGrant = (id) =>
  db.prepare(`UPDATE referrals SET status = 'pending_grant' WHERE id = ? AND status = 'pending'`)
    .run(id).changes > 0;

// ---- trade partners (one-sided follow, v1: no mutual acceptance) ----
const addTradePartner = (dealerId, partnerId) =>
  db.prepare(`INSERT OR IGNORE INTO trade_partners (dealer_id, partner_id) VALUES (?, ?)`).run(dealerId, partnerId);

const removeTradePartner = (dealerId, partnerId) =>
  db.prepare(`DELETE FROM trade_partners WHERE dealer_id = ? AND partner_id = ?`).run(dealerId, partnerId);

// Saved partners that are still approved dealers (id, name, city/state, ID).
const listTradePartners = (dealerId) =>
  db.prepare(`
    SELECT d.id, d.dealership_name, d.city, d.state, d.member_number
    FROM trade_partners tp JOIN dealers d ON d.id = tp.partner_id
    WHERE tp.dealer_id = ? AND d.status = 'approved'
    ORDER BY d.dealership_name
  `).all(dealerId);

// ---- wants (wish list) ----
const createWant = (dealerId, { make, model, trim, yearMin, yearMax, minPrice, maxPrice, mileageMin, mileageMax, radiusMiles, colors }) =>
  db.prepare(`INSERT INTO wants (dealer_id, make, model, trim, year_min, year_max, min_price, max_price, mileage_min, mileage_max, radius_miles, colors) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(dealerId, make, model || null, trim || null, yearMin || null, yearMax || null, minPrice || null, maxPrice || null, mileageMin || null, mileageMax || null, radiusMiles || null, colors || null);

const listWants = (dealerId) =>
  db.prepare(`SELECT * FROM wants WHERE dealer_id = ? ORDER BY created_at DESC`).all(dealerId);

const deleteWant = (dealerId, wantId) =>
  db.prepare(`DELETE FROM wants WHERE dealer_id = ? AND id = ?`).run(dealerId, wantId);

const countWants = (dealerId) =>
  db.prepare(`SELECT COUNT(*) AS n FROM wants WHERE dealer_id = ?`).get(dealerId).n;

// Every want with its owner's status, ZIP, and email — the matching pass.
const listWantsWithDealers = () =>
  db.prepare(`
    SELECT w.*, d.zip AS dealer_zip, d.email AS dealer_email, d.contact_name,
      d.status AS dealer_status, d.membership_status
    FROM wants w JOIN dealers d ON d.id = w.dealer_id
    ORDER BY w.created_at
  `).all();

// Stored /uploads/... paths belonging to a dealer (license photo, listing
// photos + verification reports, auction photos) — collected before a delete
// so the caller can unlink the files; the rows themselves cascade.
const getDealerFilePaths = (id) => {
  const rows = [];
  const dealer = db.prepare(`SELECT license_photo_path FROM dealers WHERE id = ?`).get(id);
  if (dealer && dealer.license_photo_path) rows.push(dealer.license_photo_path);
  rows.push(...db.prepare(
    `SELECT verification_report AS path FROM listings WHERE dealer_id = ? AND verification_report IS NOT NULL`
  ).all(id).map((r) => r.path));
  rows.push(...db.prepare(
    `SELECT p.path FROM listing_photos p JOIN listings l ON l.id = p.listing_id WHERE l.dealer_id = ?`
  ).all(id).map((r) => r.path));
  rows.push(...db.prepare(
    `SELECT p.path FROM auction_photos p JOIN auctions a ON a.id = p.auction_id WHERE a.dealer_id = ?`
  ).all(id).map((r) => r.path));
  return rows;
};

// Hard delete — listings, photos, auctions, bids, notifications and password
// resets all cascade (ON DELETE CASCADE, foreign_keys pragma ON).
const deleteDealer = (id) => db.prepare(`DELETE FROM dealers WHERE id = ?`).run(id);

// ---- listings ----
const createListing = (l) => db.prepare(`
  INSERT INTO listings (dealer_id, make, model, year, vin, mileage, price, description, verification_report, status,
    trim, body_style, drivetrain, engine, transmission, fuel, doors, color, title_status, lane)
  VALUES (@dealer_id, @make, @model, @year, @vin, @mileage, @price, @description, @verification_report, @status,
    @trim, @body_style, @drivetrain, @engine, @transmission, @fuel, @doors, @color, @title_status, @lane)
`).run({ color: null, title_status: null, status: 'active', lane: 'standard', ...l });

// Edit a listing's details (draft or live). Status is untouched — a draft
// stays a draft, a live listing stays live. Dealer-scoped: a dealer can
// only edit their own listings.
const updateListing = (id, dealerId, l) => db.prepare(`
  UPDATE listings SET make = @make, model = @model, year = @year, vin = @vin,
    mileage = @mileage, price = @price, description = @description,
    trim = @trim, body_style = @body_style, drivetrain = @drivetrain,
    engine = @engine, transmission = @transmission, fuel = @fuel,
    doors = @doors, color = @color, title_status = @title_status, lane = @lane
  WHERE id = @id AND dealer_id = @dealer_id
`).run({ id, dealer_id: dealerId, ...l });

const getActiveListingByVin = (dealerId, vin) =>
  db.prepare(`SELECT id FROM listings WHERE dealer_id = ? AND vin = ? AND status = 'active'`).get(dealerId, vin);

// Any live-or-draft listing with this VIN for this dealer (sold/removed don't
// count) — the bulk-import duplicate check, so re-importing a draft VIN
// skips instead of creating a second listing for the same car.
const getDealerListingByVin = (dealerId, vin) =>
  db.prepare(`SELECT id FROM listings WHERE dealer_id = ? AND vin = ? AND status IN ('active', 'draft')`).get(dealerId, vin);

const addListingPhoto = (listingId, p, category = null) =>
  db.prepare(`INSERT INTO listing_photos (listing_id, path, category) VALUES (?, ?, ?)`).run(listingId, p, category || null);

const getListing = (id) =>
  db.prepare(`
    SELECT l.*, d.dealership_name, d.contact_name, d.phone, d.email AS dealer_email, d.status AS seller_status, d.membership_status AS seller_membership_status
    FROM listings l JOIN dealers d ON d.id = l.dealer_id
    WHERE l.id = ?
  `).get(id);

// Public listing page (no login): selects ONLY public-safe columns — never
// price, never seller identity/contact. The dealer's approval + membership
// status ride along so the route can apply the same visibility rule as the
// board (searchListings): a listing is public only while its dealer could
// show it on the board.
const getPublicListing = (id) =>
  db.prepare(`
    SELECT l.id, l.make, l.model, l.year, l.vin, l.mileage, l.description,
      l.status, l.created_at, l.verification_report, l.trim, l.body_style,
      l.drivetrain, l.engine, l.transmission, l.fuel, l.doors, l.color,
      l.title_status,
      d.status AS dealer_status, d.membership_status AS dealer_membership_status
    FROM listings l JOIN dealers d ON d.id = l.dealer_id
    WHERE l.id = ?
  `).get(id);

// Public index + sitemap: every live ('active') listing from a dealer who
// could show it on the board, newest first, with the first photo and a
// sale-pending flag. No price, no seller identity — same public-safe rule
// as getPublicListing.
const listPublicListings = () =>
  db.prepare(`
    SELECT l.id, l.make, l.model, l.year, l.mileage, l.trim, l.created_at,
      l.verification_report,
      (SELECT path FROM listing_photos WHERE listing_id = l.id ORDER BY id LIMIT 1) AS photo,
      EXISTS (SELECT 1 FROM purchase_intents WHERE listing_id = l.id) AS sale_pending
    FROM listings l JOIN dealers d ON d.id = l.dealer_id
    WHERE l.status = 'active' AND d.status = 'approved' AND d.membership_status IN ('active', 'past_due')
    ORDER BY l.created_at DESC
  `).all();

const getListingPhotos = (listingId) =>
  db.prepare(`SELECT * FROM listing_photos WHERE listing_id = ? ORDER BY id`).all(listingId);

// Photo totals for the 15–20 rule: uncategorized photos (bulk ZIP, pre-rule)
// count toward the total only, never toward either side's minimum.
const getListingPhotoCounts = (listingId) => {
  const row = db.prepare(`
    SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN category = 'exterior' THEN 1 ELSE 0 END), 0) AS exterior,
      COALESCE(SUM(CASE WHEN category = 'interior' THEN 1 ELSE 0 END), 0) AS interior
    FROM listing_photos WHERE listing_id = ?
  `).get(listingId);
  return { total: row.total, exterior: row.exterior, interior: row.interior };
};

function searchListings({ make, maxPrice, memberNumber, dealerIds, lane }) {
  // A partner filter with no partners matches nothing (avoids `IN ()`).
  if (dealerIds && !dealerIds.length) return [];
  let sql = `
    SELECT l.*, d.dealership_name, d.zip AS seller_zip,
      (SELECT method FROM purchase_intents WHERE listing_id = l.id LIMIT 1) AS pending_method
    FROM listings l JOIN dealers d ON d.id = l.dealer_id
    WHERE l.status = 'active' AND d.status = 'approved' AND d.membership_status IN ('active', 'past_due')`;
  const params = [];
  if (make) { sql += ` AND lower(l.make) LIKE ?`; params.push(`%${make.toLowerCase()}%`); }
  if (lane) { sql += ` AND l.lane = ?`; params.push(lane); }
  if (maxPrice) { sql += ` AND l.price <= ?`; params.push(Number(maxPrice)); }
  if (memberNumber) { sql += ` AND d.member_number = ?`; params.push(Number(memberNumber)); }
  if (dealerIds && dealerIds.length) {
    sql += ` AND l.dealer_id IN (${dealerIds.map(() => '?').join(',')})`;
    params.push(...dealerIds.map(Number));
  }
  sql += ` ORDER BY l.created_at DESC`;
  return db.prepare(sql).all(...params);
}

const getDealerListings = (dealerId) =>
  db.prepare(`SELECT * FROM listings WHERE dealer_id = ? ORDER BY created_at DESC`).all(dealerId);

// ---- purchase intents (Buy flow) ----
const createPurchaseIntent = (listingId, buyerDealerId, method) =>
  db.prepare(`INSERT INTO purchase_intents (listing_id, buyer_dealer_id, method) VALUES (?, ?, ?)`).run(listingId, buyerDealerId, method);

const getPurchaseIntent = (listingId) =>
  db.prepare(`
    SELECT pi.*, d.dealership_name AS buyer_name, d.contact_name AS buyer_contact,
      d.phone AS buyer_phone, d.email AS buyer_email
    FROM purchase_intents pi JOIN dealers d ON d.id = pi.buyer_dealer_id
    WHERE pi.listing_id = ?
  `).get(listingId);

const deletePurchaseIntent = (listingId) =>
  db.prepare(`DELETE FROM purchase_intents WHERE listing_id = ?`).run(listingId);

// Public landing hero: newest active board listing, real dealers first, demo dealer
// only as a fallback. The route strips this to public-safe fields (no price, no
// seller identity) before rendering.
const getFeaturedListing = () =>
  db.prepare(`
    SELECT l.*, d.email AS dealer_email,
      (SELECT path FROM listing_photos WHERE listing_id = l.id ORDER BY id LIMIT 1) AS photo
    FROM listings l JOIN dealers d ON d.id = l.dealer_id
    WHERE l.status = 'active' AND d.status = 'approved' AND d.membership_status IN ('active', 'past_due')
    ORDER BY (d.email IN (?, ?)) ASC, l.created_at DESC
    LIMIT 1
  `).get(...DEMO_DEALER_EMAILS);

const setListingStatus = (id, dealerId, status) =>
  db.prepare(`UPDATE listings SET status = ? WHERE id = ? AND dealer_id = ?`).run(status, id, dealerId);

// Admin use: no dealer constraint.
const setListingStatusById = (id, status) =>
  db.prepare(`UPDATE listings SET status = ? WHERE id = ?`).run(status, id);

// ---- stale listings: 30 days quiet, nudge, then hide 7 days later ----
// A listing goes stale when neither its post date nor the seller's last
// "still available" confirmation is within 30 days. Listings mid-sale
// (open purchase intent) are never nudged or hidden.
const STALE_AFTER_DAYS = 30;
const EXPIRE_AFTER_NUDGE_DAYS = 7;

const listStaleCandidates = () =>
  db.prepare(`
    SELECT l.*, d.email AS dealer_email, d.contact_name, d.dealership_name
    FROM listings l JOIN dealers d ON d.id = l.dealer_id
    WHERE l.status = 'active'
      AND d.status = 'approved' AND d.membership_status IN ('active', 'past_due')
      AND l.stale_nudged_at IS NULL
      AND date(COALESCE(l.last_confirmed_at, l.created_at), '+' || ? || ' days') <= date('now')
      AND NOT EXISTS (SELECT 1 FROM purchase_intents WHERE listing_id = l.id)
  `).all(STALE_AFTER_DAYS);

const listNudgedExpired = () =>
  db.prepare(`
    SELECT l.*, d.email AS dealer_email, d.contact_name, d.dealership_name
    FROM listings l JOIN dealers d ON d.id = l.dealer_id
    WHERE l.status = 'active'
      AND l.stale_nudged_at IS NOT NULL
      AND date(l.stale_nudged_at, '+' || ? || ' days') <= date('now')
      AND NOT EXISTS (SELECT 1 FROM purchase_intents WHERE listing_id = l.id)
  `).all(EXPIRE_AFTER_NUDGE_DAYS);

const markListingNudged = (id) =>
  db.prepare(`UPDATE listings SET stale_nudged_at = datetime('now') WHERE id = ?`).run(id);

// Seller confirmed the car is still there: the 30-day clock restarts and
// any nudge clears.
const confirmListingAvailable = (id) =>
  db.prepare(`UPDATE listings SET last_confirmed_at = datetime('now'), stale_nudged_at = NULL WHERE id = ?`).run(id);

// ---- board-comp price suggestion (stale-listing nudge) ----
// Comparable board listings for a vehicle: same make + model, model year
// within 2 of the listing's year, currently listed or already sold, from
// approved dealers (active comps must also be paying members — a suspended
// dealer's car isn't on the board). Sorted by price so the caller can take
// the median.
const listPriceComps = ({ make, model, year, excludeId }) =>
  db.prepare(`
    SELECT l.price, l.status, l.year FROM listings l JOIN dealers d ON d.id = l.dealer_id
    WHERE l.id != ?
      AND lower(l.make) = lower(?) AND lower(l.model) = lower(?)
      AND l.year BETWEEN ? AND ?
      AND l.status IN ('active', 'sold')
      AND d.status = 'approved'
      AND (l.status = 'sold' OR d.membership_status IN ('active', 'past_due'))
    ORDER BY l.price
  `).all(excludeId, make, model, year - 2, year + 2);

// Suggested price for a stale listing, from board comps only. Returns null
// when there aren't enough comps to say anything honest (fewer than 2), or
// when the market median is at or above the asking price — a stale listing
// priced under the market isn't a pricing problem, so the nudge goes out
// without a price line.
function getSuggestedPrice(listing) {
  const comps = listPriceComps({
    make: listing.make, model: listing.model, year: listing.year, excludeId: listing.id,
  });
  if (comps.length < 2) return null;
  const prices = comps.map((c) => c.price).sort((a, b) => a - b);
  const mid = Math.floor(prices.length / 2);
  const median = prices.length % 2
    ? prices[mid]
    : Math.round((prices[mid - 1] + prices[mid]) / 2);
  if (median >= listing.price) return null;
  return {
    price: median,
    compCount: comps.length,
    yearMin: listing.year - 2,
    yearMax: listing.year + 2,
  };
}

// ---- password resets (admin-assisted: dealer requests, admin issues temp password) ----
const createPasswordReset = (dealerId) =>
  db.prepare(`INSERT INTO password_resets (dealer_id) VALUES (?)`).run(dealerId);

const hasOpenPasswordReset = (dealerId) =>
  !!db.prepare(`SELECT 1 FROM password_resets WHERE dealer_id = ? AND used_at IS NULL`).get(dealerId);

const listOpenPasswordResets = () =>
  db.prepare(`
    SELECT r.id, r.created_at, d.dealership_name, d.contact_name, d.email
    FROM password_resets r JOIN dealers d ON d.id = r.dealer_id
    WHERE r.used_at IS NULL ORDER BY r.created_at`).all();

const getPasswordReset = (id) =>
  db.prepare(`
    SELECT r.*, d.dealership_name, d.contact_name, d.email
    FROM password_resets r JOIN dealers d ON d.id = r.dealer_id
    WHERE r.id = ?`).get(id);

const markPasswordResetUsed = (id) =>
  db.prepare(`UPDATE password_resets SET used_at = datetime('now') WHERE id = ?`).run(id);

// ---- extra admins + one-time invite links ----
// The owner (ADMIN_EMAIL/ADMIN_PASSWORD env) is not in the admins table and
// can never be removed here. Table admins are checked at login only when the
// env credentials don't match.
const createAdminInvite = (token, expiresAt, createdByEmail) =>
  db.prepare(`INSERT INTO admin_invites (token, expires_at, created_by_email) VALUES (?, ?, ?)`)
    .run(token, expiresAt, createdByEmail);

const getAdminInvite = (token) =>
  db.prepare(`SELECT * FROM admin_invites WHERE token = ?`).get(token);

const markAdminInviteUsed = (token) =>
  db.prepare(`UPDATE admin_invites SET used_at = datetime('now') WHERE token = ?`).run(token);

const revokeAdminInvite = (token) =>
  db.prepare(`DELETE FROM admin_invites WHERE token = ?`).run(token);

const listOpenAdminInvites = () =>
  db.prepare(`SELECT * FROM admin_invites WHERE used_at IS NULL AND expires_at > datetime('now') ORDER BY created_at DESC`).all();

const createAdmin = (email, passwordHash) =>
  db.prepare(`INSERT INTO admins (email, password_hash) VALUES (?, ?)`).run(email, passwordHash);

const getAdminByEmail = (email) =>
  db.prepare(`SELECT * FROM admins WHERE email = ?`).get(email);

const getAdminById = (id) =>
  db.prepare(`SELECT id, email, created_at FROM admins WHERE id = ?`).get(id);

const listAdmins = () =>
  db.prepare(`SELECT id, email, created_at FROM admins ORDER BY created_at`).all();

const removeAdmin = (id) =>
  db.prepare(`DELETE FROM admins WHERE id = ?`).run(id);

const setDealerPassword = (id, passwordHash) =>
  db.prepare(`UPDATE dealers SET password_hash = ? WHERE id = ?`).run(passwordHash, id);

const setMustChangePassword = (id, val) =>
  db.prepare(`UPDATE dealers SET must_change_password = ? WHERE id = ?`).run(val ? 1 : 0, id);

// ---- login lockout: 5 wrong tries = a 15-minute lock ----
// The check runs before bcrypt (cheap, and a locked account never burns
// CPU on password guesses). A successful login clears the row. An expired
// lock clears the counter, so the next 5 tries are fresh.
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

const getLoginAttempt = (email, kind) =>
  db.prepare(`SELECT * FROM login_attempts WHERE email = ? AND kind = ?`).get(email, kind);

// Returns the lock expiry (ISO string) while the lock is live, else null.
function isLoginLocked(email, kind) {
  const row = getLoginAttempt(email, kind);
  if (!row || !row.locked_until) return null;
  if (new Date(row.locked_until).getTime() <= Date.now()) {
    db.prepare(`DELETE FROM login_attempts WHERE email = ? AND kind = ?`).run(email, kind);
    return null;
  }
  return row.locked_until;
}

// Record a failed login. Returns { attempts, lockedUntil, newlyLocked } —
// newlyLocked is true only on the failure that trips the lock, so the
// caller logs the lock once instead of on every blocked attempt.
function recordLoginFailure(email, kind) {
  const row = getLoginAttempt(email, kind);
  const attempts = (row ? row.attempts : 0) + 1;
  let lockedUntil = row ? row.locked_until : null;
  let newlyLocked = false;
  if (attempts >= MAX_LOGIN_ATTEMPTS && !lockedUntil) {
    lockedUntil = new Date(Date.now() + LOCKOUT_MS).toISOString();
    newlyLocked = true;
  }
  db.prepare(`
    INSERT INTO login_attempts (email, kind, attempts, locked_until, updated_at)
    VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(email, kind) DO UPDATE SET attempts = ?, locked_until = ?, updated_at = datetime('now')
  `).run(email, kind, attempts, lockedUntil, attempts, lockedUntil);
  return { attempts, lockedUntil, newlyLocked };
}

const clearLoginAttempts = (email, kind) =>
  db.prepare(`DELETE FROM login_attempts WHERE email = ? AND kind = ?`).run(email, kind);

// ---- activity log (audit trail, append-only) ----
const logActivity = ({ kind, dealerId = null, adminEmail = null, email = null, detail = null }) =>
  db.prepare(`INSERT INTO activity_log (kind, dealer_id, admin_email, email, detail) VALUES (?, ?, ?, ?, ?)`)
    .run(kind, dealerId, adminEmail, email, detail);

const listRecentActivity = (limit = 50) =>
  db.prepare(`SELECT * FROM activity_log ORDER BY created_at DESC, id DESC LIMIT ?`).all(limit);

// ---- terms version + email verification ----
const setDealerTermsVersion = (id, version) =>
  db.prepare(`UPDATE dealers SET terms_version = ?, terms_accepted_at = datetime('now') WHERE id = ?`).run(version, id);

const setDealerEmailVerified = (id) =>
  db.prepare(`UPDATE dealers SET email_verified = 1, email_verify_token = NULL, email_verify_expires = NULL WHERE id = ?`).run(id);

const setEmailVerifyToken = (id, token, expiresAt) =>
  db.prepare(`UPDATE dealers SET email_verify_token = ?, email_verify_expires = ? WHERE id = ?`).run(token, expiresAt, id);

const getDealerByVerifyToken = (token) =>
  db.prepare(`SELECT * FROM dealers WHERE email_verify_token = ?`).get(token);

// ---- dealer employee logins ----
// The owner keeps logging in via the dealers table; employees live here.
// Email uniqueness is enforced across BOTH tables by the callers (login and
// signup/add-employee check dealers + dealer_users) — SQLite can't express
// a cross-table UNIQUE constraint.
const setEmployeeLoginsEnabled = (dealerId, val) =>
  db.prepare(`UPDATE dealers SET employee_logins_enabled = ? WHERE id = ?`).run(val ? 1 : 0, dealerId);

// Buyer opt-in for "live auction started" broadcast alerts (in-app + email).
// Per-dealer, owner-controlled; alerts go to the dealer's own email, so the
// setting lives on the dealer row like the employee-logins toggle.
const setNotifyLiveAuctions = (dealerId, val) =>
  db.prepare(`UPDATE dealers SET notify_live_auctions = ? WHERE id = ?`).run(val ? 1 : 0, dealerId);

const createDealerUser = ({ dealer_id, name, email, password_hash, access_level }) =>
  db.prepare(`INSERT INTO dealer_users (dealer_id, name, email, password_hash, access_level) VALUES (?, ?, ?, ?, ?)`)
    .run(dealer_id, name, email, password_hash, ['sell', 'buy', 'both'].includes(access_level) ? access_level : 'both');

const getDealerUserByEmail = (email) =>
  db.prepare(`SELECT * FROM dealer_users WHERE email = ?`).get(email);

const getDealerUserById = (id) =>
  db.prepare(`SELECT * FROM dealer_users WHERE id = ?`).get(id);

const listDealerUsers = (dealerId) =>
  db.prepare(`SELECT id, dealer_id, name, email, role, access_level, active, must_change_password, created_at FROM dealer_users WHERE dealer_id = ? ORDER BY created_at`).all(dealerId);

const setDealerUserActive = (id, dealerId, val) =>
  db.prepare(`UPDATE dealer_users SET active = ? WHERE id = ? AND dealer_id = ?`).run(val ? 1 : 0, id, dealerId);

// Owner changes an employee's access level; it applies on the employee's
// next request (access is re-read from the DB per request — see lib/auth).
const setDealerUserAccessLevel = (id, dealerId, level) =>
  db.prepare(`UPDATE dealer_users SET access_level = ? WHERE id = ? AND dealer_id = ?`).run(level, id, dealerId);

const setDealerUserPassword = (id, passwordHash) =>
  db.prepare(`UPDATE dealer_users SET password_hash = ? WHERE id = ?`).run(passwordHash, id);

const setDealerUserMustChange = (id, val) =>
  db.prepare(`UPDATE dealer_users SET must_change_password = ? WHERE id = ?`).run(val ? 1 : 0, id);

// ---- live auctions ----
const createAuction = (a) => db.prepare(`
  INSERT INTO auctions (dealer_id, make, model, year, vin, mileage, trim, body_style, drivetrain,
    engine, transmission, fuel, doors, description, target_price, radius, ends_at, status, created_at)
  VALUES (@dealer_id, @make, @model, @year, @vin, @mileage, @trim, @body_style, @drivetrain,
    @engine, @transmission, @fuel, @doors, @description, @target_price, @radius, @ends_at, 'live', @created_at)
`).run(a);

const addAuctionPhoto = (auctionId, p, category = null) =>
  db.prepare(`INSERT INTO auction_photos (auction_id, path, category) VALUES (?, ?, ?)`).run(auctionId, p, category || null);

const getAuctionPhotos = (auctionId) =>
  db.prepare(`SELECT * FROM auction_photos WHERE auction_id = ? ORDER BY id`).all(auctionId);

// Same 15–20 rule totals as listings (see getListingPhotoCounts).
const getAuctionPhotoCounts = (auctionId) => {
  const row = db.prepare(`
    SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN category = 'exterior' THEN 1 ELSE 0 END), 0) AS exterior,
      COALESCE(SUM(CASE WHEN category = 'interior' THEN 1 ELSE 0 END), 0) AS interior
    FROM auction_photos WHERE auction_id = ?
  `).get(auctionId);
  return { total: row.total, exterior: row.exterior, interior: row.interior };
};

// Effective status: a 'live' auction past its end time reads as 'ended'.
function withEffectiveStatus(a) {
  if (a && a.status === 'live' && new Date(a.ends_at).getTime() <= Date.now()) {
    return { ...a, status: 'ended' };
  }
  return a;
}

const getAuction = (id) => {
  const a = db.prepare(`
    SELECT a.*, d.dealership_name, d.contact_name, d.phone, d.email AS dealer_email, d.zip AS seller_zip, d.status AS seller_status, d.membership_status AS seller_membership_status
    FROM auctions a JOIN dealers d ON d.id = a.dealer_id
    WHERE a.id = ?
  `).get(id);
  return withEffectiveStatus(a);
};

const listAuctions = () =>
  db.prepare(`
    SELECT a.*, d.dealership_name, d.zip AS seller_zip,
      (SELECT MAX(amount) FROM auction_bids WHERE auction_id = a.id) AS high_bid,
      (SELECT COUNT(*) FROM auction_bids WHERE auction_id = a.id) AS bid_count
    FROM auctions a JOIN dealers d ON d.id = a.dealer_id
    WHERE d.status = 'approved' AND d.membership_status IN ('active','past_due')
    ORDER BY a.created_at DESC
  `).all().map(withEffectiveStatus);

const getDealerAuctions = (dealerId) =>
  db.prepare(`SELECT * FROM auctions WHERE dealer_id = ? ORDER BY created_at DESC`).all(dealerId)
    .map(withEffectiveStatus);

const getAuctionBids = (auctionId) =>
  db.prepare(`
    SELECT b.*, d.dealership_name
    FROM auction_bids b JOIN dealers d ON d.id = b.dealer_id
    WHERE b.auction_id = ? ORDER BY b.amount DESC, b.created_at ASC
  `).all(auctionId);

const getHighBid = (auctionId) =>
  db.prepare(`
    SELECT b.*, d.dealership_name, d.contact_name, d.phone, d.email AS dealer_email
    FROM auction_bids b JOIN dealers d ON d.id = b.dealer_id
    WHERE b.auction_id = ? ORDER BY b.amount DESC, b.created_at ASC LIMIT 1
  `).get(auctionId);

const placeBid = (auctionId, dealerId, amount) =>
  db.prepare(`INSERT INTO auction_bids (auction_id, dealer_id, amount, created_at) VALUES (?, ?, ?, ?)`)
    .run(auctionId, dealerId, amount, new Date().toISOString());

const extendAuction = (id, endsAtIso) =>
  db.prepare(`UPDATE auctions SET ends_at = ? WHERE id = ?`).run(endsAtIso, id);

const setAuctionStatus = (id, status) =>
  db.prepare(`UPDATE auctions SET status = ? WHERE id = ?`).run(status, id);

const acceptAuctionBid = (id, bidId) =>
  db.prepare(`UPDATE auctions SET status = 'accepted', winner_bid_id = ? WHERE id = ?`).run(bidId, id);

const getBidById = (id) =>
  db.prepare(`
    SELECT b.*, d.dealership_name, d.contact_name, d.phone, d.email AS dealer_email
    FROM auction_bids b JOIN dealers d ON d.id = b.dealer_id
    WHERE b.id = ?
  `).get(id);

// Approved dealers with a live membership (auction alert + bidding pool).
// past_due dealers are included: a failing card flags them for the admin but
// they keep trading until Stripe gives up and the membership goes inactive.
const listActiveDealers = () =>
  db.prepare(`SELECT * FROM dealers WHERE status = 'approved' AND membership_status IN ('active', 'past_due')`).all();

// ---- notifications ----
const createNotification = (dealerId, kind, refId, message) =>
  db.prepare(`INSERT INTO notifications (dealer_id, kind, ref_id, message, created_at) VALUES (?, ?, ?, ?, ?)`)
    .run(dealerId, kind, refId, message, new Date().toISOString());

const listUnreadNotifications = (dealerId) =>
  db.prepare(`SELECT * FROM notifications WHERE dealer_id = ? AND read_at IS NULL ORDER BY created_at DESC`).all(dealerId);

const markNotificationsRead = (dealerId) =>
  db.prepare(`UPDATE notifications SET read_at = ? WHERE dealer_id = ? AND read_at IS NULL`)
    .run(new Date().toISOString(), dealerId);

// Newest notifications first, for the dashboard "Wire" feed. Includes read
// ones — the feed is recent activity, not just the unread alert count.
const listRecentNotifications = (dealerId, limit = 6) =>
  db.prepare(`SELECT * FROM notifications WHERE dealer_id = ? ORDER BY created_at DESC LIMIT ?`)
    .all(dealerId, limit);

// Want matches that landed today (UTC date on the notification), for the
// dashboard stats row.
const countWantMatchesToday = (dealerId) => {
  const today = new Date().toISOString().slice(0, 10);
  return db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE dealer_id = ? AND kind = 'want_match' AND substr(created_at, 1, 10) = ?`)
    .get(dealerId, today).n;
};

// ---- demo dealers (admin-posted demo listings + Mike's login) ----
// demo@ is the original demo seller; demo1@ is Mike Zimmerman's demo login.
// Both are approved + active, never billed, protected from suspend/remove,
// and their listings are flagged as demo on the board.
const DEMO_DEALER_EMAIL = 'demo@tradeautox.com';
const DEMO_DEALER_EMAILS = ['demo@tradeautox.com', 'demo1@tradeautox.com', 'demomaster@tradeautox.com'];
const isDemoDealerEmail = (email) => DEMO_DEALER_EMAILS.includes(email);
const DEMO_DEALERS = [
  { email: 'demo@tradeautox.com', dealership_name: 'TradeAutoX (demo)', contact_name: 'TradeAutoX' },
  { email: 'demo1@tradeautox.com', dealership_name: 'TradeAutoX (demo 1)', contact_name: 'Mike Zimmerman' },
  { email: 'demomaster@tradeautox.com', dealership_name: 'TradeAutoX (demo master)', contact_name: 'Louis Spaeth' },
];
async function ensureDemoDealer() {
  const bcrypt = require('bcryptjs');
  const crypto = require('crypto');
  for (const demo of DEMO_DEALERS) {
    let d = getDealerByEmail(demo.email);
    if (!d) {
      const info = createDealer({
        dealership_name: demo.dealership_name,
        contact_name: demo.contact_name,
        email: demo.email,
        password_hash: await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 12),
        phone: '',
        license_number: 'DEMO',
        license_photo_path: null,
        terms_accepted_at: new Date().toISOString(),
        terms_version: TERMS_VERSION,
        email_verified: 1,
        zip: '30339',
      });
      d = getDealerById(info.lastInsertRowid);
    }
    if (d.status !== 'approved') setDealerStatus(d.id, 'approved');
    if (d.membership_status !== 'active') setMembership(d.id, 'active');
    if (!d.zip) setDealerZip(d.id, '30339');
  }
  backfillMemberNumbers(); // lazily-created demo dealers get the next IDs
  return getDealerById(getDealerByEmail(DEMO_DEALER_EMAIL).id);
}

// Protected upload lookup: license photos are admin-only; verification
// reports follow listing access. Returns null for ordinary vehicle photos.
const getProtectedUpload = (uploadPath) => {
  const lic = db.prepare(`SELECT id FROM dealers WHERE license_photo_path = ?`).get(uploadPath);
  if (lic) return { kind: 'license', dealerId: lic.id };
  const rep = db.prepare(`SELECT l.id, l.dealer_id, l.status, d.status AS dealer_status, d.membership_status
    FROM listings l JOIN dealers d ON d.id = l.dealer_id WHERE l.verification_report = ?`).get(uploadPath);
  if (rep) return { kind: 'report', ...rep };
  return null;
};
try { db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_purchase_intents_listing ON purchase_intents(listing_id)`); } catch (e) { console.error('[db] purchase intent unique index skipped:', e.message); }

module.exports = {
  getProtectedUpload,
  createDealer, getDealerByEmail, getDealerById, getDealerByStripeCustomer,
  setDealerStatus, setStripeCustomer, setMembership, setDealerPassword, setMustChangePassword,
  setDealerZip, setDealerAddress, listDealersByStatus, listAllDealers, getDealerFilePaths, deleteDealer,
  assignMemberNumber, getDealerByMemberNumber, backfillMemberNumbers,
  MAX_LOGIN_ATTEMPTS, LOCKOUT_MS, getLoginAttempt, isLoginLocked, recordLoginFailure, clearLoginAttempts,
  logActivity, listRecentActivity,
  setDealerTermsVersion, setDealerEmailVerified, setEmailVerifyToken, getDealerByVerifyToken,
  STALE_AFTER_DAYS, EXPIRE_AFTER_NUDGE_DAYS, listStaleCandidates, listNudgedExpired,
  markListingNudged, confirmListingAvailable, listPriceComps, getSuggestedPrice,
  createReferral, getReferralByReferred, listReferralsByReferrer, listAllReferrals,
  markReferralEarned, markReferralPendingGrant,
  addTradePartner, removeTradePartner, listTradePartners,
  createWant, listWants, deleteWant, countWants, listWantsWithDealers,
  createPurchaseIntent, getPurchaseIntent, deletePurchaseIntent,
  createListing, updateListing, getActiveListingByVin, getDealerListingByVin, addListingPhoto, getListing, getListingPhotos,
  getPublicListing, listPublicListings,
  getListingPhotoCounts, getAuctionPhotoCounts,
  searchListings, getDealerListings, getFeaturedListing, setListingStatus, setListingStatusById,
  createPasswordReset, hasOpenPasswordReset, listOpenPasswordResets,
  getPasswordReset, markPasswordResetUsed,
  createAdminInvite, getAdminInvite, markAdminInviteUsed, revokeAdminInvite,
  listOpenAdminInvites, createAdmin, getAdminByEmail, getAdminById, listAdmins, removeAdmin,
  setEmployeeLoginsEnabled, setNotifyLiveAuctions, createDealerUser, getDealerUserByEmail, getDealerUserById,
  listDealerUsers, setDealerUserActive, setDealerUserAccessLevel, setDealerUserPassword, setDealerUserMustChange,
  createAuction, addAuctionPhoto, getAuctionPhotos, getAuction, listAuctions,
  getDealerAuctions, getAuctionBids, getHighBid, placeBid, extendAuction,
  setAuctionStatus, acceptAuctionBid, getBidById, listActiveDealers,
  createNotification, listUnreadNotifications, markNotificationsRead,
  listRecentNotifications, countWantMatchesToday,
  ensureDemoDealer, DEMO_DEALER_EMAIL, DEMO_DEALER_EMAILS, isDemoDealerEmail,
};
