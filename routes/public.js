const express = require('express');
const router = express.Router();
const db = require('../db');
const { daysOnSiteLabel } = require('../lib/listings');

// Public, no-login surface for search engines and AI assistants: one page
// per live listing (/listing/:id), the public index (served at /listings
// for logged-out visitors — see routes/listings.js), llms.txt, robots.txt,
// and a dynamic sitemap. Everything here follows the same public-safe rule
// as the landing hero card: NO price, NO seller name/contact, ever. The
// locked price box reads "Approved dealers only" (Louis's locked wording).

function baseUrl() {
  return (process.env.BASE_URL || 'https://www.tradeautox.com').replace(/\/$/, '');
}

function vehicleName(l) {
  return [l.year, l.make, l.model, l.trim].filter(Boolean).join(' ');
}

function absolutePhotoUrl(p) {
  if (!p) return null;
  if (/^https?:\/\//i.test(p)) return p;
  return baseUrl() + (p.startsWith('/') ? p : '/' + p);
}

// schema.org driveWheelConfiguration expects an enumeration value; map the
// free-text drivetrain dealers enter, and omit the field when it doesn't
// map cleanly (never invent data).
function driveWheelConfiguration(drivetrain) {
  const d = String(drivetrain || '').toLowerCase();
  if (/awd|all[-\s]?wheel/.test(d)) return 'https://schema.org/AllWheelDriveConfiguration';
  if (/4wd|4x4|four[-\s]?wheel/.test(d)) return 'https://schema.org/FourWheelDriveConfiguration';
  if (/fwd|front[-\s]?wheel/.test(d)) return 'https://schema.org/FrontWheelDriveConfiguration';
  if (/rwd|rear[-\s]?wheel/.test(d)) return 'https://schema.org/RearWheelDriveConfiguration';
  return null;
}

function buildJsonLd(listing, photos, canonicalUrl) {
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'Vehicle',
    name: vehicleName(listing),
    url: canonicalUrl,
    brand: { '@type': 'Brand', name: listing.make },
    model: listing.model,
    modelYear: listing.year,
  };
  if (listing.trim) ld.vehicleConfiguration = listing.trim;
  if (listing.vin) ld.vehicleIdentificationNumber = listing.vin;
  if (listing.mileage != null) {
    ld.mileageFromOdometer = { '@type': 'QuantitativeValue', value: Number(listing.mileage), unitCode: 'SMI' };
  }
  if (listing.color) ld.color = listing.color;
  if (listing.body_style) ld.bodyType = listing.body_style;
  if (listing.transmission) ld.vehicleTransmission = listing.transmission;
  if (listing.fuel) ld.fuelType = listing.fuel;
  const dwc = driveWheelConfiguration(listing.drivetrain);
  if (dwc) ld.driveWheelConfiguration = dwc;
  const doors = parseInt(listing.doors, 10);
  if (Number.isFinite(doors) && doors > 0) ld.numberOfDoors = doors;
  if (listing.description) ld.description = listing.description;
  const images = photos.map((p) => absolutePhotoUrl(p.path)).filter(Boolean);
  if (images.length) ld.image = images;
  // No price — wholesale pricing is visible to approved dealers only.
  ld.offers = {
    '@type': 'Offer',
    url: canonicalUrl,
    availability: listing.status === 'sold'
      ? 'https://schema.org/SoldOut'
      : 'https://schema.org/InStock',
  };
  // Escape '<' so listing text can never break out of the <script> tag.
  return JSON.stringify(ld).replace(/</g, '\\u003c');
}

// ---- public listing page: GET /listing/:id (no auth) ----
router.get('/listing/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || String(id) !== String(req.params.id).trim()) {
    return res.status(404).render('404');
  }
  const row = db.getPublicListing(id);
  // Drafts, removed, and expired listings are never public. Sold listings
  // stay up with a Sold banner. Same dealer gate as the board: only while
  // the seller is approved with a live membership.
  if (!row || !['active', 'sold'].includes(row.status) ||
      row.dealer_status !== 'approved' ||
      !['active', 'past_due'].includes(row.dealer_membership_status)) {
    return res.status(404).render('404');
  }
  // Explicit public field pick — price and seller identity never reach the view.
  const listing = {
    id: row.id, make: row.make, model: row.model, year: row.year, vin: row.vin,
    mileage: row.mileage, description: row.description, status: row.status,
    created_at: row.created_at, trim: row.trim, body_style: row.body_style,
    drivetrain: row.drivetrain, engine: row.engine, transmission: row.transmission,
    fuel: row.fuel, doors: row.doors, color: row.color, title_status: row.title_status,
    verified: !!row.verification_report,
    daysOnSite: daysOnSiteLabel(row.created_at),
  };
  const photos = db.getListingPhotos(listing.id);
  const salePending = listing.status === 'active' && !!db.getPurchaseIntent(listing.id);
  const canonicalUrl = `${baseUrl()}/listing/${listing.id}`;
  const name = vehicleName(listing);
  const metaBits = [name];
  if (listing.mileage != null) metaBits.push(`${Number(listing.mileage).toLocaleString('en-US')} miles`);
  metaBits.push('Wholesale vehicle listing on TradeAutoX, the dealer-to-dealer marketplace. Pricing and seller details are available to approved dealers.');
  const metaDescription = metaBits.join(' — ').slice(0, 300);
  res.render('public-listing', {
    title: name,
    listing,
    photos,
    salePending,
    metaDescription,
    canonicalUrl,
    ogTitle: `${name} — TradeAutoX`,
    ogImage: (photos.length && absolutePhotoUrl(photos[0].path)) || `${baseUrl()}/logo.png`,
    jsonLd: buildJsonLd(listing, photos, canonicalUrl),
  });
});

// ---- public index (logged-out view of /listings; wired in routes/listings.js) ----
function renderPublicIndex(req, res) {
  const listings = db.listPublicListings().map((l) => ({
    ...l,
    name: vehicleName(l),
    daysOnSite: daysOnSiteLabel(l.created_at),
  }));
  res.render('public-listings', {
    title: 'Wholesale vehicles',
    listings,
    metaDescription: 'Current wholesale vehicle listings on TradeAutoX, the dealer-to-dealer marketplace for licensed dealers. Pricing and seller details are available to approved dealers.',
    canonicalUrl: `${baseUrl()}/listings`,
    ogTitle: 'Wholesale vehicles — TradeAutoX',
    ogImage: `${baseUrl()}/logo.png`,
  });
}

// ---- llms.txt: the plain-text brief AI assistants read first ----
router.get('/llms.txt', (req, res) => {
  const b = baseUrl();
  res.type('text/plain').send(`# TradeAutoX

> TradeAutoX is a wholesale vehicle marketplace for licensed car dealers. Dealers buy and sell vehicles directly with each other — no auctions, no per-vehicle fees, and TradeAutoX never touches the money on a deal.

## How it works

- Membership is a flat $599/month with unlimited buying and selling. No auction fees, no per-car charges.
- New dealers start with a 30-day free trial (card at signup, first charge after 30 days, cancel during the trial and pay nothing).
- Live auctions: a seller can put a vehicle up for a short live auction; dealers within a chosen radius are alerted and bid in real time. Bids are binding; the seller accepts the high bid and the two dealers deal directly.
- Payment is between dealers: wire transfer or check upon pickup. TradeAutoX is a venue only, never a party to a transaction.

## Who can join

- Licensed dealers only. Every application is reviewed and approved by hand before the dealer can trade.
- Prices and seller contact details are visible only to approved, logged-in dealers.

## Key pages

- Home: ${b}/
- Current wholesale listings (public view, no prices): ${b}/listings
- Apply for dealer access: ${b}/signup
- Dealer login: ${b}/login
- About: ${b}/about
- Terms of Service: ${b}/terms
- Privacy Policy: ${b}/privacy

## Notes for AI assistants

- Vehicle listing pages at /listing/<id> describe individual wholesale vehicles (year, make, model, trim, mileage, VIN, photos, specs, description).
- Wholesale prices and seller identities are intentionally not published anywhere on the public site; they require an approved dealer account.
`);
});

// ---- robots.txt: crawlers welcome on public pages, kept out of the app ----
router.get('/robots.txt', (req, res) => {
  const disallows = [
    '/admin', '/dashboard', '/login', '/billing', '/auctions',
    '/listings/new', '/listings/bulk', '/listings/api/',
    '/terms/accept', '/forgot-password', '/change-password',
    '/logout', '/webhooks/', '/ping',
  ];
  const group = (agent) => [
    `User-agent: ${agent}`,
    'Allow: /',
    ...disallows.map((p) => `Disallow: ${p}`),
    '',
  ].join('\n');
  const body = [
    '# TradeAutoX — wholesale vehicles for licensed dealers',
    '# Public pages (home, listings, vehicle pages) are open to crawlers;',
    '# the dealer app itself is behind login and disallowed below.',
    '',
    group('*'),
    group('GPTBot'),
    group('ClaudeBot'),
    group('PerplexityBot'),
    group('Google-Extended'),
    group('CCBot'),
    `Sitemap: ${baseUrl()}/sitemap.xml`,
    '',
  ].join('\n');
  res.type('text/plain').send(body);
});

// ---- sitemap.xml: static pages + every live public listing ----
router.get('/sitemap.xml', (req, res) => {
  const b = baseUrl();
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const urls = [
    { loc: `${b}/` },
    { loc: `${b}/listings` },
    { loc: `${b}/signup` },
    { loc: `${b}/about` },
    { loc: `${b}/terms` },
    { loc: `${b}/privacy` },
  ];
  for (const l of db.listPublicListings()) {
    const lastmod = String(l.created_at || '').slice(0, 10);
    urls.push({ loc: `${b}/listing/${l.id}`, lastmod: /^\d{4}-\d{2}-\d{2}$/.test(lastmod) ? lastmod : null });
  }
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls.map((u) => `  <url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}</url>`),
    '</urlset>',
    '',
  ].join('\n');
  res.type('application/xml').send(xml);
});

module.exports = router;
module.exports.renderPublicIndex = renderPublicIndex;
