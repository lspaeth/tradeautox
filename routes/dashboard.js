const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { requireLogin, requireMember, requireOwner, isOwnerSession, currentDealerUser, canSell, canBuy, accessLevel, accessLevelLabel, isValidAccessLevel, BOARD_ACCESS_STATUSES } = require('../lib/auth');
const { stripeConfigured } = require('../lib/stripe');
const { cleanZip, isValidZip, distanceMiles } = require('../lib/geo');
const { daysOnSite, daysOnSiteLabel, PAYMENT_METHODS } = require('../lib/listings');
const { wantLabel, listingMatchesWant, WANT_COLORS } = require('../lib/wants');

const router = express.Router();

// Settings forms live on /settings but post here; send the dealer back to
// the page they came from.
const backTo = (req) => {
  const ref = req.get('referer') || '';
  if (ref.includes('/settings')) return '/settings';
  if (ref.includes('/wants')) return '/wants';
  return '/dashboard';
};

router.get('/', requireLogin, (req, res) => {
  const dealer = db.getDealerById(req.session.dealerId);
  if (!dealer) { req.session.destroy(() => res.redirect('/login')); return; }
  const employeeUser = currentDealerUser(req);
  const isMember = dealer.status === 'approved' && BOARD_ACCESS_STATUSES.includes(dealer.membership_status);
  const listings = db.getDealerListings(dealer.id)
    .map((l) => {
      const intent = l.status === 'active' ? db.getPurchaseIntent(l.id) : null;
      return {
        ...l,
        photoCounts: db.getListingPhotoCounts(l.id),
        daysOnSite: daysOnSiteLabel(l.created_at),
        staleNudged: !!l.stale_nudged_at,
        pendingSale: intent ? (PAYMENT_METHODS[intent.method] || intent.method) : null,
        pendingBuyer: intent ? intent.buyer_name : null,
        pendingDays: intent ? Math.max(0, Math.floor((Date.now() - new Date(intent.created_at + 'Z').getTime()) / 86400000)) : null,
      };
    });
  const notifications = db.listUnreadNotifications(dealer.id);
  const myAuctions = db.getDealerAuctions(dealer.id).slice(0, 5);
  const liveNearMe = isMember && dealer.zip
    ? db.listAuctions().filter((a) => a.status === 'live' && a.dealer_id !== dealer.id)
        .map((a) => ({ ...a, distance: distanceMiles(dealer.zip, a.seller_zip) }))
        .filter((a) => a.distance != null && a.distance <= a.radius)
    : [];
  // Referrals: the link is tied to the member ID, so only dealers who have
  // one (approved) can refer. Counts are earned vs still pending payment.
  const baseUrl = (process.env.BASE_URL || 'https://www.tradeautox.com').replace(/\/$/, '');
  const referralLink = dealer.member_number ? `${baseUrl}/signup?ref=${dealer.member_number}` : null;
  const myReferrals = dealer.member_number ? db.listReferralsByReferrer(dealer.id) : [];
  const referralCounts = {
    earned: myReferrals.filter((r) => r.status === 'earned').length,
    pending: myReferrals.filter((r) => r.status !== 'earned').length,
  };
  // Relative "x min ago" label for a UTC "YYYY-MM-DD HH:MM:SS" timestamp.
  const relTime = (createdAt) => {
    const t = Date.parse(String(createdAt || '').replace(' ', 'T') + 'Z');
    if (Number.isNaN(t)) return '';
    const mins = Math.max(0, Math.floor((Date.now() - t) / 60000));
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins} min ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs} hr ago`;
    const days = Math.floor(hrs / 24);
    return days === 1 ? 'Yesterday' : `${days} days ago`;
  };

  // ---- Dashboard data (all real, from the live DB) ----
  const now = Date.now();
  const boardListings = isMember ? db.searchListings({}) : [];
  const dayAgo = new Date(now - 86400000).toISOString();
  const boardNew24h = boardListings.filter((l) => l.created_at >= dayAgo).length;
  const liveAll = isMember ? db.listAuctions().filter((a) => a.status === 'live') : [];
  const liveCount = liveAll.length;
  const highBidsTotal = liveAll.reduce((s, a) => s + (a.high_bid || 0), 0);
  const wantsMatchedToday = db.countWantMatchesToday(dealer.id);
  const retailOldAgeCount = isMember ? db.searchListings({ lane: 'retail_old_age' }).length : 0;
  const retailOldAge = (isMember ? db.searchListings({ lane: 'retail_old_age' }) : [])
    .slice(0, 4)
    .map((l) => ({ ...l, photo: (db.getListingPhotos(l.id)[0] || {}).path || null, daysOnSite: daysOnSiteLabel(l.created_at) }));
  // Live auctions the dealer can bid on (not their own), soonest-ending first.
  const liveAuctions = liveAll
    .filter((a) => a.dealer_id !== dealer.id)
    .sort((x, y) => new Date(x.ends_at) - new Date(y.ends_at))
    .slice(0, 6)
    .map((a) => {
      const high = db.getHighBid(a.id);
      const distance = dealer.zip ? distanceMiles(dealer.zip, a.seller_zip) : null;
      return {
        ...a,
        photo: (db.getAuctionPhotos(a.id)[0] || {}).path || null,
        highBidder: high ? high.dealership_name : null,
        distance,
        nearYou: distance != null && distance <= a.radius,
        msLeft: new Date(a.ends_at).getTime() - now,
      };
    });
  const soonest = liveAuctions[0] || null;
  const endsInLabel = (msLeft) => {
    const mins = Math.max(0, Math.round(msLeft / 60000));
    if (mins < 60) return `under ${mins} min`;
    return `${Math.floor(mins / 60)} hr ${mins % 60} min`;
  };
  // Wants, each with how many board units match it right now (own listings excluded).
  const wantsWithMatches = db.listWants(dealer.id).map((w) => ({
    ...w,
    label: wantLabel(w),
    matchCount: boardListings
      .filter((l) => l.dealer_id !== dealer.id)
      .filter((l) => listingMatchesWant(l, w)).length,
  }));
  const recentNotifications = db.listRecentNotifications(dealer.id, 6).map((n) => ({ ...n, whenLabel: relTime(n.created_at), isNew: !n.read_at }));
  // Hero greeting + lede, from real counts only. The name is whoever is
  // signed in on this login: the employee's first name for employee logins,
  // the dealer contact's first name for the owner, dealership name as a
  // last resort. Nothing is hardcoded.
  const hourET = Number(new Date().toLocaleString('en-US', { timeZone: 'America/New_York', hour: 'numeric', hour12: false }));
  const greeting = hourET < 12 ? 'Good morning' : hourET < 17 ? 'Good afternoon' : 'Good evening';
  const sessionName = (employeeUser && employeeUser.name) || dealer.contact_name || dealer.dealership_name || '';
  const firstName = sessionName.split(' ')[0] || 'there';
  const plural = (n, one, many) => n === 1 ? one : many;
  let heroLede;
  if (liveCount > 0 && wantsMatchedToday > 0) {
    heroLede = `${liveCount} ${plural(liveCount, 'auction is', 'auctions are')} live, ${wantsMatchedToday} of your wants just matched, and fresh metal is hitting the board. Time to work it.`;
  } else if (liveCount > 0) {
    heroLede = `${liveCount} ${plural(liveCount, 'auction is', 'auctions are')} live and fresh metal is hitting the board. Time to work it.`;
  } else if (boardListings.length > 0) {
    heroLede = `The board has ${boardListings.length} ${plural(boardListings.length, 'unit', 'units')} on it — fresh metal is hitting the board. Time to work it.`;
  } else {
    heroLede = 'The board is quiet right now — list a car and get it moving.';
  }
  // Ticker tape: recent real activity only. Nothing invented.
  const vehicleLabel = (v) => `${v.year} ${v.make} ${v.model}${v.trim ? ' ' + v.trim : ''}`;
  const tickerItems = [];
  liveAuctions.slice(0, 3).forEach((a) => tickerItems.push({
    tag: 'HOT', cls: 'hot', url: `/auctions/${a.id}`,
    text: `${vehicleLabel(a)} ends in ${endsInLabel(a.msLeft)} — ${a.bid_count} ${plural(a.bid_count, 'bid', 'bids')}`,
  }));
  boardListings.slice(0, 3).forEach((l) => tickerItems.push({
    tag: 'NEW', cls: '', url: `/listing/${l.id}`,
    text: `${vehicleLabel(l)} just hit the board — ${l.dealership_name}`,
  }));
  retailOldAge.slice(0, 2).forEach((l) => tickerItems.push({
    tag: 'RETAIL OLD AGE', cls: 'hot', url: `/listing/${l.id}`,
    text: `${vehicleLabel(l)} — $${Number(l.price).toLocaleString('en-US')} fixed, no haggling`,
  }));
  if (wantsMatchedToday > 0) tickerItems.push({
    tag: 'WANT MATCH', cls: 'up', url: '/wants',
    text: `${wantsMatchedToday} of your wants matched today`,
  });
  if (!tickerItems.length) tickerItems.push({ tag: '', cls: '', text: 'The board is quiet right now — list a car and get it moving.' });
  // ---- Inventory Command Center (my listings, enriched with real signals) ----
  // Interest = other dealers' wants matching this unit, right now.
  // Market = board median for the same make/model/year band, only when at
  // least 2 comps exist and the median sits below the asking price.
  const otherWants = isMember ? db.listWantsWithDealers().filter((w) => w.dealer_id !== dealer.id) : [];
  const myEnriched = listings.map((l) => ({
    ...l,
    photo: (db.getListingPhotos(l.id)[0] || {}).path || null,
    photoCount: db.getListingPhotos(l.id).length,
    days: daysOnSite(l.created_at),
    daysLabel: daysOnSiteLabel(l.created_at),
    salePending: !!db.getPurchaseIntent(l.id),
    market: isMember ? db.getSuggestedPrice(l) : null,
    interest: otherWants.filter((w) => listingMatchesWant(l, w)).length,
  }));
  // Needs Action: drafts (photos incomplete) + live units with a sale pending.
  const needsAction = myEnriched.filter((l) => l.status === 'draft' || (l.status === 'active' && l.salePending));
  // Aged 45+: active units on the board 45 days or more — the banner's count.
  const aged45 = myEnriched.filter((l) => l.status === 'active' && l.days != null && l.days >= 45);
  // Price Alerts: active units where the board median sits below the ask.
  const priceAlerts = myEnriched.filter((l) => l.status === 'active' && l.market);
  // ---- Today's Opportunities: real counts only, no invented pipeline ----
  const endingSoonCount = liveAuctions.filter((a) => a.msLeft <= 2 * 3600000).length;
  res.render('dashboard', {
    dealer,
    listings,
    notifications,
    myAuctions,
    freshest: boardListings
      .filter((l) => l.dealer_id !== dealer.id)
      .slice(0, 5)
      .map((l) => ({ ...l, photo: (db.getListingPhotos(l.id)[0] || {}).path || null, daysLabel: daysOnSiteLabel(l.created_at) })),
    liveNearMe,
    tradePartners: db.listTradePartners(dealer.id),
    wants: db.listWants(dealer.id).map((w) => ({ ...w, label: wantLabel(w) })),
    referralLink,
    myReferrals,
    referralCounts,
    // Dashboard locals
    needsAction,
    aged45,
    priceAlerts,
    endingSoonCount,
    boardCount: boardListings.length,
    boardNew24h,
    liveCount,
    highBidsTotal,
    wantsMatchedToday,
    retailOldAgeCount,
    retailOldAge,
    liveAuctions,
    soonestEndsIn: soonest ? endsInLabel(soonest.msLeft) : null,
    soonestLabel: soonest ? vehicleLabel(soonest) : null,
    wantsWithMatches,
    recentNotifications,
    greeting,
    firstName,
    heroLede,
    tickerItems,
    isOwner: isOwnerSession(req),
    employeeUser,
    canSell: canSell(req),
    canBuy: canBuy(req),
    employeeAccessLabel: employeeUser ? accessLevelLabel(accessLevel(req)) : null,
    mustChangePassword: employeeUser ? !!employeeUser.must_change_password : !!dealer.must_change_password,
    employees: isOwnerSession(req) ? db.listDealerUsers(dealer.id) : [],
    notice: req.query.notice || null,
    error: req.query.error || null,
    stripeConfigured: stripeConfigured() && !!process.env.STRIPE_PRICE_ID,
  });
  // Shown once as new; clear the unread flag after rendering.
  if (notifications.length) db.markNotificationsRead(dealer.id);
});

router.post('/zip', requireOwner, (req, res) => {
  const dealer = db.getDealerById(req.session.dealerId);
  if (!dealer) return res.redirect('/login');
  if (!isValidZip(req.body.zip)) {
    return res.redirect(backTo(req) + '?notice=' + encodeURIComponent('Please enter a valid 5-digit ZIP code.'));
  }
  db.setDealerZip(dealer.id, cleanZip(req.body.zip));
  db.setDealerAddress(dealer.id, {
    address: (req.body.address || '').trim(),
    city: (req.body.city || '').trim(),
    state: (req.body.state || '').trim(),
  });
  res.redirect(backTo(req) + '?notice=' + encodeURIComponent('Dealership address saved.'));
});

// ---- Employee logins (owner only) ----
// Toggle: off = the dealership is owner-only, exactly as before; on = the
// Employees section below opens up and employee logins work.
router.post('/employee-logins', requireOwner, (req, res) => {
  const on = req.body.enabled === '1';
  db.setEmployeeLoginsEnabled(req.session.dealerId, on);
  res.redirect(backTo(req) + '?notice=' + encodeURIComponent(
    on ? 'Employee logins are on — add people below and they can sign in with their own email.'
       : 'Employee logins are off — only the owner login works now.'));
});

// ---- Live auction alerts (owner only) ----
// Buyer opt-in: off = no "live auction started" broadcast alerts (in-app or
// email) when another dealer goes live; on = alerted when a live auction
// starts inside the seller's radius. Transactional notices (outbid, won,
// sold) are unaffected either way.
router.post('/live-auction-alerts', requireOwner, (req, res) => {
  const on = req.body.enabled === '1';
  db.setNotifyLiveAuctions(req.session.dealerId, on);
  res.redirect(backTo(req) + '?notice=' + encodeURIComponent(
    on ? 'Live auction alerts are on — we\'ll notify you when a dealer near you goes live.'
       : 'Live auction alerts are off — you won\'t be notified when a dealer near you goes live.'));
});

// Add an employee: name + email + temporary password + access level
// (sell only / buy only / both — defaults to both, i.e. today's behavior).
// First login forces a password change. Email must be unique across all
// dealers and employees.
router.post('/employees', requireOwner, (req, res) => {
  const dealer = db.getDealerById(req.session.dealerId);
  if (!dealer) return res.redirect('/login');
  const fail = (msg) => res.redirect(backTo(req) + '?error=' + encodeURIComponent(msg));
  if (!dealer.employee_logins_enabled) return fail('Switch employee logins on first.');
  const name = (req.body.name || '').trim();
  const email = (req.body.email || '').trim().toLowerCase();
  const tempPassword = req.body.temp_password || '';
  const level = isValidAccessLevel(req.body.access_level) ? req.body.access_level : 'both';
  if (!name || !email || !/.+@.+\..+/.test(email)) return fail('Enter the employee\u2019s name and a valid email address.');
  if (tempPassword.length < 8) return fail('Temporary password must be at least 8 characters.');
  if (db.getDealerByEmail(email) || db.getDealerUserByEmail(email)) {
    return fail('That email already has an account — every login needs its own email.');
  }
  db.createDealerUser({
    dealer_id: dealer.id,
    name,
    email,
    password_hash: bcrypt.hashSync(tempPassword, 12),
    access_level: level,
  });
  res.redirect(backTo(req) + '?notice=' + encodeURIComponent(
    `${name} can now sign in with ${email} and the temporary password — they\u2019ll set their own password on first login. Access: ${accessLevelLabel(level)}.`));
});

// Change an employee's access level. Applies on their next request.
router.post('/employees/:id/access', requireOwner, (req, res) => {
  const user = db.getDealerUserById(req.params.id);
  if (!user || user.dealer_id !== req.session.dealerId) return res.redirect(backTo(req));
  const level = req.body.access_level;
  if (!isValidAccessLevel(level)) return res.redirect(backTo(req) + '?error=' + encodeURIComponent('Pick an access level: sell only, buy only, or both.'));
  db.setDealerUserAccessLevel(user.id, user.dealer_id, level);
  res.redirect(backTo(req) + '?notice=' + encodeURIComponent(
    `${user.name} now has ${accessLevelLabel(level).toLowerCase()} access.`));
});

// Deactivate / reactivate one employee. Deactivated employees can't log in;
// their past activity stays under the dealership.
router.post('/employees/:id/toggle', requireOwner, (req, res) => {
  const user = db.getDealerUserById(req.params.id);
  if (!user || user.dealer_id !== req.session.dealerId) return res.redirect(backTo(req));
  db.setDealerUserActive(user.id, user.dealer_id, user.active ? 0 : 1);
  res.redirect(backTo(req) + '?notice=' + encodeURIComponent(
    user.active ? `${user.name} can no longer sign in.` : `${user.name} can sign in again.`));
});

// Trade partners (one-sided follow, v1): add a dealer by member ID.
router.post('/trade-partners', requireMember, (req, res) => {
  const dealer = db.getDealerById(req.session.dealerId);
  if (!dealer) return res.redirect('/login');
  const fail = (msg) => res.redirect(backTo(req) + '?error=' + encodeURIComponent(msg));
  const raw = (req.body.member_number || '').trim();
  const n = parseInt(raw, 10);
  if (!n) return fail('Enter a dealer ID to add.');
  const partner = db.getDealerByMemberNumber(n);
  if (!partner) return fail('That dealer ID is not available.');
  if (partner.id === dealer.id) return fail("You can't add yourself as a trade partner.");
  if (partner.status !== 'approved' || !BOARD_ACCESS_STATUSES.includes(partner.membership_status)) {
    return fail('That dealer ID is not available.');
  }
  if (db.listTradePartners(dealer.id).some((p) => p.id === partner.id)) {
    return fail(`${partner.dealership_name} (ID ${n}) is already one of your trade partners.`);
  }
  db.addTradePartner(dealer.id, partner.id);
  res.redirect(backTo(req) + '?notice=' + encodeURIComponent(`Added ${partner.dealership_name} (ID ${n}) to your trade partners.`));
});

// Remove a trade partner.
router.post('/trade-partners/:partnerId/remove', requireMember, (req, res) => {
  db.removeTradePartner(req.session.dealerId, req.params.partnerId);
  res.redirect(backTo(req) + '?notice=' + encodeURIComponent('Trade partner removed.'));
});

// Save a Want (wish list): make + optional model, year range, price range,
// mileage range, color choices, radius around the dealer's own ZIP. Max 10
// per dealer. When a matching vehicle lists, the dealer gets an in-app alert
// + email and the seller gets a match alert too (without ever learning who
// wants the car); Wants are private and never shown to anyone else.
router.post('/wants', requireMember, (req, res) => {
  const dealer = db.getDealerById(req.session.dealerId);
  if (!dealer) return res.redirect('/login');
  const fail = (msg) => res.redirect(backTo(req) + '?error=' + encodeURIComponent(msg));
  const make = (req.body.make || '').trim();
  const model = (req.body.model || '').trim();
  const trim = (req.body.trim || '').trim().slice(0, 60);
  const yearMin = parseInt(req.body.year_min, 10) || null;
  const yearMax = parseInt(req.body.year_max, 10) || null;
  const num = (v) => parseInt(String(v || '').replace(/[^0-9]/g, ''), 10) || null;
  const minPrice = num(req.body.min_price);
  const maxPrice = num(req.body.max_price);
  const mileageMin = num(req.body.mileage_min);
  const mileageMax = num(req.body.mileage_max);
  // Color checkboxes: one value per ticked box (a lone string when only one
  // is ticked). Whitelist against the known list; none ticked = any color.
  const rawColors = req.body.colors;
  const picked = (Array.isArray(rawColors) ? rawColors : (rawColors ? [rawColors] : []))
    .map((c) => String(c).trim().toLowerCase())
    .filter((c) => WANT_COLORS.includes(c));
  const colors = picked.length ? [...new Set(picked)].join(',') : null;
  const radiusRaw = (req.body.radius_miles || '').trim();
  const radiusMiles = radiusRaw === '' ? null
    : ([25, 50, 100, 250].includes(Number(radiusRaw)) ? Number(radiusRaw) : null);
  if (!make) return fail('Enter a make for your Want (e.g. Chevrolet).');
  if (yearMin && (yearMin < 1900 || yearMin > 2100)) return fail('Enter a valid earliest year.');
  if (yearMax && (yearMax < 1900 || yearMax > 2100)) return fail('Enter a valid latest year.');
  if (yearMin && yearMax && yearMin > yearMax) return fail("The earliest year can't be after the latest year.");
  if (minPrice && minPrice <= 0) return fail('Enter a valid min price.');
  if (maxPrice && maxPrice <= 0) return fail('Enter a valid max price.');
  if (minPrice && maxPrice && minPrice > maxPrice) return fail("The min price can't be above the max price.");
  if (mileageMin && mileageMin < 0) return fail('Enter a valid min mileage.');
  if (mileageMax && mileageMax < 0) return fail('Enter a valid max mileage.');
  if (mileageMin && mileageMax && mileageMin > mileageMax) return fail("The min mileage can't be above the max mileage.");
  if (radiusRaw !== '' && radiusMiles == null) return fail('Pick a valid radius for your Want.');
  if (db.countWants(dealer.id) >= 10) return fail('You already have 10 Wants — remove one before adding another.');
  db.createWant(dealer.id, { make, model, trim, yearMin, yearMax, minPrice, maxPrice, mileageMin, mileageMax, radiusMiles, colors });
  res.redirect(backTo(req) + '?notice=' + encodeURIComponent(
    `Want saved — we'll ping you when a ${make}${model ? ' ' + model : ''} lists${radiusMiles ? ` within ${radiusMiles} miles` : ''}.`));
});

// Remove a Want.
router.post('/wants/:id/remove', requireMember, (req, res) => {
  db.deleteWant(req.session.dealerId, req.params.id);
  res.redirect(backTo(req) + '?notice=' + encodeURIComponent('Want removed.'));
});

module.exports = router;
