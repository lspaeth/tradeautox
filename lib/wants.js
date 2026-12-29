// Wants (wish list): a dealer saves a search — make, model, year range,
// max price, radius around their own ZIP — and when a matching listing goes
// live they get an in-app alert + email, the same two channels as live
// auction alerts. Wants stay private: only the owning dealer ever sees
// them, and the seller is never told who is hunting for their car.
const db = require('../db');
const { distanceMiles } = require('./geo');
const { normalizeColor } = require('./colors');
const { sendMail, wantMatchEmail, sellerWantMatchEmail } = require('./mail');

// Colors a Want may pick, as checkboxes on the form — stored comma-separated,
// NULL/empty = any color. Color is a list of choices, never one exact color:
// a customer shopping a Sierra in black, gray, or white ticks all three.
const WANT_COLORS = ['black', 'white', 'gray', 'silver', 'red', 'blue', 'green', 'brown', 'tan', 'gold', 'orange'];

function wantColors(want) {
  return String(want.colors || '').split(',').map((c) => c.trim().toLowerCase()).filter(Boolean);
}

// One-line human label for a Want, used on the dashboard.
function wantLabel(want) {
  const years = want.year_min && want.year_max ? `${want.year_min}–${want.year_max}`
    : want.year_min ? `${want.year_min} or newer`
    : want.year_max ? `${want.year_max} or older` : '';
  const bits = [years, want.make, want.model, want.trim].filter(Boolean).join(' ');
  const fmt = (n) => `$${Number(n).toLocaleString('en-US')}`;
  const price = want.min_price && want.max_price ? `${fmt(want.min_price)}–${fmt(want.max_price)}`
    : want.min_price ? `from ${fmt(want.min_price)}`
    : want.max_price ? `up to ${fmt(want.max_price)}` : '';
  const miles = (n) => `${Number(n).toLocaleString('en-US')} mi`;
  const mileage = want.mileage_min && want.mileage_max ? `${miles(want.mileage_min)}–${miles(want.mileage_max)}`
    : want.mileage_min ? `${miles(want.mileage_min)}+`
    : want.mileage_max ? `under ${miles(want.mileage_max)}` : '';
  const colors = wantColors(want);
  const colorText = colors.length > 2
    ? `${colors.slice(0, -1).join(', ')}, or ${colors[colors.length - 1]}`
    : colors.length === 2 ? `${colors[0]} or ${colors[1]}`
    : colors.length === 1 ? colors[0] : '';
  const radius = want.radius_miles ? `within ${want.radius_miles} mi` : 'anywhere';
  return [bits, price, mileage, colorText, radius].filter(Boolean).join(' · ');
}

// Make/model match mirrors the board search: case-insensitive substring.
// Year, price, and mileage bounds are open when the Want leaves them blank.
// A listing with no mileage on file can't confirm a mileage range, so it
// doesn't match a Want that sets one.
// Color is a list of choices: the listing's color must normalize to one of
// them (lib/colors.js — "Summit White" is white, "Satin Steel Metallic" is
// gray, "Midnight Amethyst" is purple and matches nothing). A listing whose
// color can't be normalized can't confirm a color, so it doesn't match a
// Want that sets one — same honest rule as the mileage range.
function listingMatchesWant(listing, want) {
  const make = String(listing.make || '').toLowerCase();
  const model = String(listing.model || '').toLowerCase();
  if (!make.includes(String(want.make || '').toLowerCase().trim())) return false;
  if (want.model && !model.includes(String(want.model).toLowerCase().trim())) return false;
  if (want.trim && !String(listing.trim || '').toLowerCase().includes(String(want.trim).toLowerCase().trim())) return false;
  if (want.year_min && listing.year < want.year_min) return false;
  if (want.year_max && listing.year > want.year_max) return false;
  if (want.min_price && listing.price < want.min_price) return false;
  if (want.max_price && listing.price > want.max_price) return false;
  if ((want.mileage_min || want.mileage_max) && (listing.mileage == null)) return false;
  if (want.mileage_min && listing.mileage < want.mileage_min) return false;
  if (want.mileage_max && listing.mileage > want.mileage_max) return false;
  const colors = wantColors(want);
  if (colors.length) {
    const base = normalizeColor(listing.color);
    if (!base || !colors.includes(base)) return false;
  }
  return true;
}

// Ping every dealer whose Want matches this listing — once per dealer per
// listing, even when two of their Wants match. Skips the seller's own Wants
// and dealers who aren't approved, active members. Radius is measured from
// the seller's ZIP to the wanter's ZIP (same math as auction alerts); a Want
// with no radius matches anywhere, and one whose distance can't be computed
// is skipped when a radius is set. Fire-and-forget: mail failures are
// logged, never thrown, so a listing can never fail to publish over email.
//
// The seller is told too — once per listing, even when several Wants match
// it — but never WHO wants the car: no wanter name, dealership, or Want
// details, only that their listing matches a Want on the board.
function notifyWantMatches(listingId) {
  try {
    const listing = db.getListing(listingId);
    if (!listing || listing.status !== 'active') return;
    const seller = db.getDealerById(listing.dealer_id);
    if (!seller || !seller.zip) return;
    const vehicle = `${listing.year} ${listing.make} ${listing.model}`;
    const notified = new Set();
    for (const want of db.listWantsWithDealers()) {
      if (want.dealer_id === listing.dealer_id) continue;
      if (notified.has(want.dealer_id)) continue;
      if (want.dealer_status !== 'approved') continue;
      if (!['active', 'past_due'].includes(want.membership_status)) continue;
      if (!listingMatchesWant(listing, want)) continue;
      let dist = null;
      if (want.radius_miles) {
        dist = distanceMiles(seller.zip, want.dealer_zip);
        if (dist == null || dist > want.radius_miles) continue;
      }
      notified.add(want.dealer_id);
      db.createNotification(want.dealer_id, 'want_match', listing.id,
        `Want match${dist != null ? ` ${dist} mi away` : ''}: ${vehicle} — $${Number(listing.price).toLocaleString('en-US')} · ${listing.dealership_name}`);
      sendMail({ to: want.dealer_email, ...wantMatchEmail({ contact_name: want.contact_name }, listing, want, dist) })
        .catch((e) => console.error('[mail] want match failed:', e.message));
    }
    if (notified.size > 0) {
      db.createNotification(listing.dealer_id, 'want_match_seller', listing.id,
        `Your ${vehicle} matches a Want on the board — ${notified.size} approved ${notified.size === 1 ? 'dealer wants' : 'dealers want'} one like it.`);
      sendMail({ to: seller.email, ...sellerWantMatchEmail(seller, listing) })
        .catch((e) => console.error('[mail] seller want match failed:', e.message));
    }
  } catch (e) {
    console.error('[wants] notify failed:', e.message);
  }
}

// Distinct approved dealers (never the seller) whose Want matches this
// listing, radius included — the anonymized demand count shown to sellers.
function demandCountForListing(listing) {
  const seller = db.getDealerById(listing.dealer_id);
  const dealers = new Set();
  for (const want of db.listWantsWithDealers()) {
    if (want.dealer_id === listing.dealer_id) continue;
    if (want.dealer_status !== 'approved') continue;
    if (!['active', 'past_due'].includes(want.membership_status)) continue;
    if (!listingMatchesWant(listing, want)) continue;
    if (want.radius_miles) {
      const dist = seller && seller.zip ? distanceMiles(seller.zip, want.dealer_zip) : null;
      if (dist == null || dist > want.radius_miles) continue;
    }
    dealers.add(want.dealer_id);
  }
  return dealers.size;
}

// Want Board aggregate: demand grouped by vehicle only. No dealer identity,
// no price, mileage, color, or radius ever leaves this function.
function wantedBoard() {
  const groups = new Map();
  for (const want of db.listWantsWithDealers()) {
    if (want.dealer_status !== 'approved') continue;
    if (!['active', 'past_due'].includes(want.membership_status)) continue;
    const key = [want.make, want.model || '', want.trim || '', want.year_min || '', want.year_max || ''].join('|').toLowerCase();
    if (!groups.has(key)) groups.set(key, { make: want.make, model: want.model, trim: want.trim, year_min: want.year_min, year_max: want.year_max, dealers: new Set() });
    groups.get(key).dealers.add(want.dealer_id);
  }
  return [...groups.values()]
    .map((g) => ({ make: g.make, model: g.model, trim: g.trim, year_min: g.year_min, year_max: g.year_max, dealerCount: g.dealers.size }))
    .sort((a, b) => b.dealerCount - a.dealerCount || String(a.make).localeCompare(String(b.make)));
}

module.exports = { WANT_COLORS, wantColors, wantLabel, listingMatchesWant, notifyWantMatches, demandCountForListing, wantedBoard };
