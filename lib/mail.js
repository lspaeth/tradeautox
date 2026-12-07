// Outgoing email via SMTP (nodemailer). Configured through env vars; if the
// SMTP settings are absent, sending is skipped with a console warning so the
// app never crashes for lack of email config.
const nodemailer = require('nodemailer');

let transporter = null;

function mailConfigured() {
  return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

function getTransporter() {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: Number(process.env.SMTP_PORT) === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
  }
  return transporter;
}

async function sendMail({ to, subject, text, html }) {
  if (!mailConfigured()) {
    console.warn(`[mail] skipped email to ${to} — SMTP is not configured`);
    return false;
  }
  await getTransporter().sendMail({
    from: process.env.MAIL_FROM || process.env.SMTP_USER,
    to,
    subject,
    text,
    html,
  });
  return true;
}

function welcomeEmail(dealer) {
  const baseUrl = (process.env.BASE_URL || 'https://tradeautox-production.up.railway.app').replace(/\/$/, '');
  const subject = 'Welcome to TradeAutoX — your application is approved';
  const idLine = dealer.member_number
    ? `Your member ID is ${dealer.member_number} — other dealers can find your inventory by it.`
    : '';
  const text =
`Hi ${dealer.contact_name},

Your TradeAutoX application for ${dealer.dealership_name} has been approved — welcome aboard.
${idLine ? '\n' + idLine + '\n' : ''}
Here's how to get rolling:
1. Log in at ${baseUrl}/login
2. Activate your $599/month membership to start buying and selling (no auction fees, no per-vehicle cut)
3. List your inventory — attach a Vintel verification report to earn the Verified badge

TradeAutoX is a pure venue: sales happen directly between dealers, as-is.

See you on the lot,
TradeAutoX`;
  const html = brandedEmail({
    title: 'Welcome to TradeAutoX',
    bodyHtml:
`<p style="${BODY_P}">Hi ${dealer.contact_name},</p>
<p style="${BODY_P}">Your application for <strong style="color:#ffffff;">${dealer.dealership_name}</strong> has been approved — welcome aboard.</p>
${dealer.member_number ? `<p style="${BODY_P}">Your member <strong style="color:#ffffff;">ID is ${dealer.member_number}</strong> — other dealers can find your inventory by it.</p>` : ''}
<p style="${BODY_P}"><strong style="color:#ffffff;">Here's how to get rolling:</strong></p>
<ol style="${BODY_P}padding-left:22px;">
<li style="margin-bottom:8px;">Log in at <a href="${baseUrl}/login" style="${BODY_LINK}">${baseUrl}/login</a></li>
<li style="margin-bottom:8px;">Activate your <strong style="color:#ffffff;">$599/month membership</strong> to start buying and selling — no auction fees, no per-vehicle cut</li>
<li>List your inventory — attach a Vintel verification report to earn the Verified badge</li>
</ol>
<p style="${BODY_P}">TradeAutoX is a pure venue: sales happen directly between dealers, as-is.</p>
<p style="${BODY_P_LAST}">See you on the lot,<br><strong style="color:#ffffff;">TradeAutoX</strong></p>`,
  });
  return { subject, text, html };
}

// Admin alert when a dealer's membership payment goes bad. Sent on the
// transition only (active → past_due, or → inactive) so retries don't spam.
function paymentProblemEmail(dealer, membershipStatus) {
  const what = membershipStatus === 'past_due'
    ? 'their $599 payment FAILED and Stripe is retrying the card'
    : 'their subscription has ENDED (canceled/unpaid) — they are no longer paying';
  const subject = membershipStatus === 'past_due'
    ? `TradeAutoX payment failed: ${dealer.dealership_name}`
    : `TradeAutoX subscription ended: ${dealer.dealership_name}`;
  const text =
`Payment problem on TradeAutoX:

Dealership: ${dealer.dealership_name}
Contact: ${dealer.contact_name} (${dealer.email}${dealer.phone ? `, ${dealer.phone}` : ''})
Status: ${what}.

While past due, the dealer keeps full board access — they're only locked out if Stripe gives up and the subscription ends (inactive). You can also suspend or remove them from the admin panel.

— TradeAutoX (automatic alert)`;
  const html = brandedEmail({
    title: 'TradeAutoX payment problem',
    bodyHtml:
`<p style="${BODY_P}"><strong style="color:#ffffff;">${dealer.dealership_name}</strong> — ${what}.</p>
<p style="${BODY_P}">Contact: ${dealer.contact_name} (${dealer.email}${dealer.phone ? `, ${dealer.phone}` : ''})</p>
<p style="${BODY_P}">While past due, the dealer keeps full board access — they're only locked out if Stripe gives up and the subscription ends (inactive). You can also suspend or remove them from the admin panel.</p>
<p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.6;color:#9ca3af;">Automatic alert from the Stripe webhook.</p>`,
  });
  return { subject, text, html };
}

function baseUrl() {
  return (process.env.BASE_URL || 'https://tradeautox-production.up.railway.app').replace(/\/$/, '');
}

// Shared branded wrapper for the buyer/seller emails — same look as the
// soft-launch email: black logo header, red accent bar, dark body, black
// footer. `title` renders as a white heading above the body (omit it when
// the email has no heading). `light` keeps the body white with black text
// for the printable deal sheet — only the header/footer are branded there.
const BODY_TEXT = 'font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.65;color:#e5e5e5;';
const BODY_P = `margin:0 0 16px;${BODY_TEXT}`;
const BODY_P_LAST = `margin:0;${BODY_TEXT}`;
// Inline link and standalone button, same red as the dashboard.
const BODY_LINK = 'color:#ff5a4d;text-decoration:none;font-weight:700;';
const BODY_BTN = 'display:inline-block;background:#e8322a;color:#ffffff;font-weight:700;text-decoration:none;padding:12px 22px;border-radius:10px;font-family:Arial,Helvetica,sans-serif;font-size:16px;';

function brandedEmail({ title, bodyHtml, light = false }) {
  const bodyBg = light ? '#ffffff' : '#14161a';
  const titleHtml = title
    ? `<h1 style="margin:0 0 18px;font-family:Arial,Helvetica,sans-serif;font-size:24px;line-height:1.25;color:#ffffff;">${title}</h1>`
    : '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#0a0b0d" style="background-color:#0a0b0d;">
<tr><td align="center" style="padding:0;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="${bodyBg}" style="width:600px;max-width:600px;table-layout:fixed;background-color:${bodyBg};">
<tr><td align="center" bgcolor="#000000" style="padding:24px 20px 18px;background-color:#000000;">
<a href="https://www.tradeautox.com"><img src="https://www.tradeautox.com/logo.png" width="240" alt="TradeAutoX" style="display:block;border:0;width:240px;height:auto;"></a>
<p style="margin:12px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;letter-spacing:2px;color:#9ca3af;">WHOLESALE VEHICLES, ON DEMAND</p>
</td></tr>
<tr><td bgcolor="#e8322a" height="4" style="height:4px;font-size:4px;line-height:4px;background-color:#e8322a;">&nbsp;</td></tr>
<tr><td style="padding:30px 40px 28px;background-color:${bodyBg};">
${titleHtml}${bodyHtml}
</td></tr>
<tr><td bgcolor="#000000" style="padding:16px 40px;background-color:#000000;">
<p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.6;color:#9ca3af;">TradeAutoX &mdash; Wholesale vehicles, on demand. Licensed dealers only.<br><a href="https://www.tradeautox.com" style="color:#ff5a4d;text-decoration:none;">tradeautox.com</a></p>
</td></tr>
</table>
</td></tr>
</table>`;
}

function auctionAlertEmail(dealer, auction, distance) {
  const vehicle = `${auction.year} ${auction.make} ${auction.model}${auction.trim ? ' ' + auction.trim : ''}`;
  const subject = `Live auction near you: ${vehicle}`;
  const text =
`Hi ${dealer.contact_name},

A live TradeAutoX auction just started${distance != null ? ` ${distance} miles from you` : ''}:

${vehicle}${auction.mileage ? ` — ${Number(auction.mileage).toLocaleString('en-US')} miles` : ''}
Seller: ${auction.dealership_name}
Bidding ends soon — jump in: ${baseUrl()}/auctions/${auction.id}

TradeAutoX is a pure venue: sales happen directly between dealers, as-is.`;
  const html = brandedEmail({
    title: 'Live auction near you',
    bodyHtml:
`<p style="${BODY_P}">Hi ${dealer.contact_name},</p>
<p style="${BODY_P}">A live TradeAutoX auction just started${distance != null ? ` <strong style="color:#ffffff;">${distance} miles from you</strong>` : ''}:</p>
<p style="${BODY_P}"><strong style="color:#ffffff;">${vehicle}</strong>${auction.mileage ? ` — ${Number(auction.mileage).toLocaleString('en-US')} miles` : ''}<br>Seller: ${auction.dealership_name}</p>
<p style="${BODY_P}">Bidding ends soon — <a href="${baseUrl()}/auctions/${auction.id}" style="${BODY_LINK}">jump into the auction room</a>.</p>
<p style="${BODY_P_LAST}">TradeAutoX is a pure venue: sales happen directly between dealers, as-is.</p>`,
  });
  return { subject, text, html };
}

// A vehicle matching a dealer's saved Want just listed — same shape as the
// auction alert, linking to the listing instead of an auction room.
function wantMatchEmail(dealer, listing, want, distance) {
  const vehicle = `${listing.year} ${listing.make} ${listing.model}`;
  const subject = `Want match: ${vehicle} — $${Number(listing.price).toLocaleString('en-US')}`;
  const text =
`Hi ${dealer.contact_name},

A vehicle matching your Want just listed on TradeAutoX${distance != null ? ` ${distance} miles from you` : ''}:

${vehicle}${listing.mileage ? ` — ${Number(listing.mileage).toLocaleString('en-US')} miles` : ''}
Asking $${Number(listing.price).toLocaleString('en-US')} — Seller: ${listing.dealership_name}
View it: ${baseUrl()}/listings/${listing.id}

TradeAutoX is a pure venue: sales happen directly between dealers, as-is.`;
  const html = brandedEmail({
    title: 'A car you\'re hunting just listed',
    bodyHtml:
`<p style="${BODY_P}">Hi ${dealer.contact_name},</p>
<p style="${BODY_P}">A vehicle matching your Want just listed on TradeAutoX${distance != null ? ` <strong style="color:#ffffff;">${distance} miles from you</strong>` : ''}:</p>
<p style="${BODY_P}"><strong style="color:#ffffff;">${vehicle}</strong>${listing.mileage ? ` — ${Number(listing.mileage).toLocaleString('en-US')} miles` : ''}<br>Asking <strong style="color:#ffffff;">$${Number(listing.price).toLocaleString('en-US')}</strong> — Seller: ${listing.dealership_name}</p>
<p style="${BODY_P}"><a href="${baseUrl()}/listings/${listing.id}" style="${BODY_BTN}">View the listing</a></p>
<p style="${BODY_P_LAST}">TradeAutoX is a pure venue: sales happen directly between dealers, as-is.</p>`,
  });
  return { subject, text, html };
}

// The seller side of a Want match: their listing matches a Want another
// dealer saved — but the wanter is never named, and no Want details are
// shared beyond what the seller already knows about their own car.
function sellerWantMatchEmail(dealer, listing) {
  const vehicle = `${listing.year} ${listing.make} ${listing.model}`;
  const subject = `Your ${vehicle} matches a Want on the board`;
  const text =
`Hi ${dealer.contact_name},

Your ${vehicle} just listed on TradeAutoX — and it matches a Want another dealer saved on the board. A buyer is already hunting for one like it:

${vehicle}${listing.mileage ? ` — ${Number(listing.mileage).toLocaleString('en-US')} miles` : ''}
Your asking price: $${Number(listing.price).toLocaleString('en-US')}
View your listing: ${baseUrl()}/listings/${listing.id}

TradeAutoX is a pure venue: sales happen directly between dealers, as-is.`;
  const html = brandedEmail({
    title: 'A dealer is hunting for a car like yours',
    bodyHtml:
`<p style="${BODY_P}">Hi ${dealer.contact_name},</p>
<p style="${BODY_P}">Your <strong style="color:#ffffff;">${vehicle}</strong> just listed — and it matches a Want another dealer saved on the board. A buyer is already hunting for one like it.</p>
<p style="${BODY_P}"><strong style="color:#ffffff;">${vehicle}</strong>${listing.mileage ? ` — ${Number(listing.mileage).toLocaleString('en-US')} miles` : ''}<br>Your asking price: <strong style="color:#ffffff;">$${Number(listing.price).toLocaleString('en-US')}</strong></p>
<p style="${BODY_P}"><a href="${baseUrl()}/listings/${listing.id}" style="${BODY_BTN}">View your listing</a></p>
<p style="${BODY_P_LAST}">TradeAutoX is a pure venue: sales happen directly between dealers, as-is.</p>`,
  });
  return { subject, text, html };
}

function auctionWonEmail(dealer, auction, bid) {
  const vehicle = `${auction.year} ${auction.make} ${auction.model}${auction.trim ? ' ' + auction.trim : ''}`;
  const subject = `You won the auction: ${vehicle}`;
  const text =
`Hi ${dealer.contact_name},

Your bid of $${Number(bid.amount).toLocaleString('en-US')} was accepted for the ${vehicle}.

Contact the seller to complete the deal:
${auction.dealership_name} — ${auction.contact_name}
Phone: ${auction.phone || '—'}
Email: ${auction.dealer_email}

TradeAutoX is a pure venue: the sale is directly between you and the seller, as-is.`;
  const html = brandedEmail({
    title: 'You won the auction',
    bodyHtml:
`<p style="${BODY_P}">Hi ${dealer.contact_name},</p>
<p style="${BODY_P}">Your bid of <strong style="color:#ffffff;">$${Number(bid.amount).toLocaleString('en-US')}</strong> was accepted for the <strong style="color:#ffffff;">${vehicle}</strong>.</p>
<p style="${BODY_P}"><strong style="color:#ffffff;">Contact the seller to complete the deal:</strong><br>
${auction.dealership_name} — ${auction.contact_name}<br>
Phone: ${auction.phone || '—'}<br>
Email: ${auction.dealer_email}</p>
<p style="${BODY_P_LAST}">TradeAutoX is a pure venue: the sale is directly between you and the seller, as-is.</p>`,
  });
  return { subject, text, html };
}

function auctionSoldEmail(dealer, auction, bid) {
  const vehicle = `${auction.year} ${auction.make} ${auction.model}${auction.trim ? ' ' + auction.trim : ''}`;
  const subject = `Your auction sold: ${vehicle}`;
  const text =
`Hi ${dealer.contact_name},

You accepted a bid of $${Number(bid.amount).toLocaleString('en-US')} for the ${vehicle}.

Contact the buyer to complete the deal:
${bid.dealership_name} — ${bid.contact_name}
Phone: ${bid.phone || '—'}
Email: ${bid.dealer_email}

TradeAutoX is a pure venue: the sale is directly between you and the buyer, as-is.`;
  const html = brandedEmail({
    title: 'Your auction sold',
    bodyHtml:
`<p style="${BODY_P}">Hi ${dealer.contact_name},</p>
<p style="${BODY_P}">You accepted a bid of <strong style="color:#ffffff;">$${Number(bid.amount).toLocaleString('en-US')}</strong> for the <strong style="color:#ffffff;">${vehicle}</strong>.</p>
<p style="${BODY_P}"><strong style="color:#ffffff;">Contact the buyer to complete the deal:</strong><br>
${bid.dealership_name} — ${bid.contact_name}<br>
Phone: ${bid.phone || '—'}<br>
Email: ${bid.dealer_email}</p>
<p style="${BODY_P_LAST}">TradeAutoX is a pure venue: the sale is directly between you and the buyer, as-is.</p>`,
  });
  return { subject, text, html };
}

// Deal sheet, emailed to BOTH buyer and seller when a buyer clicks Buy on a
// listing. Print-friendly on purpose: white background, black text, plain
// sections, no dark fills — either side can print it and keep it with the
// deal. Buyer and seller are listed separately, each with dealership, point
// of contact, phone, email, and street address (when on file). The seller's
// contact is called out for pickup: the buyer knows who to ask for on arrival.
function dealSheetEmail({ seller, buyer, listing, method }) {
  const vehicle = `${listing.year} ${listing.make} ${listing.model}${listing.trim ? ' ' + listing.trim : ''}`;
  const methodLabel = method === 'wire' ? 'Wire transfer' : 'Check upon pickup';
  const price = `$${Number(listing.price).toLocaleString('en-US')}`;
  const date = new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const partyLines = (d) => [
    `<strong>${d.dealership_name}</strong>`,
    `Point of contact: ${d.contact_name}`,
    `Phone: ${d.phone || 'Not on file'}`,
    `Email: ${d.email}`,
    ...(d.address ? [`${d.address}`] : []),
    ...([d.city, d.state].filter(Boolean).join(', ') || d.zip ? [`${[d.city, d.state].filter(Boolean).join(', ')}${d.zip ? ' ' + d.zip : ''}`.trim()] : []),
  ].join('<br>');
  const partyText = (d) => [
    d.dealership_name,
    `Point of contact: ${d.contact_name}`,
    `Phone: ${d.phone || 'Not on file'}`,
    `Email: ${d.email}`,
    ...(d.address ? [d.address] : []),
    ...([d.city, d.state].filter(Boolean).join(', ') || d.zip ? [`${[d.city, d.state].filter(Boolean).join(', ')}${d.zip ? ' ' + d.zip : ''}`.trim()] : []),
  ].join('\n');
  const subject = `TradeAutoX deal sheet: ${vehicle} — ${methodLabel}`;
  const text =
`TRADEAUTOX DEAL SHEET — ${date}

Vehicle: ${vehicle}
${listing.vin ? `VIN: ${listing.vin}\n` : ''}${listing.mileage ? `Mileage: ${Number(listing.mileage).toLocaleString('en-US')} mi\n` : ''}Price: ${price}
Payment: ${methodLabel}

SELLER
${partyText(seller)}

BUYER
${partyText(buyer)}

WHEN THE BUYER ARRIVES, ASK FOR: ${seller.contact_name} (${seller.phone || seller.email})

What happens next:
- Seller: pull the car and mark it sold on your TradeAutoX dashboard.
- Buyer: ${method === 'wire' ? 'send the wire to the seller and arrange pickup.' : 'bring the check when you pick the car up.'}

Print this email for your records. TradeAutoX is a pure venue — the sale is directly between buyer and seller, as-is.`;
  // Branded header/footer, but the body stays white with black text — the
  // deal sheet is print-friendly on purpose (see the function comment).
  const html = brandedEmail({
    light: true,
    bodyHtml:
`<div style="font-family:Georgia,serif;color:#000">
<h1 style="font-size:22px;border-bottom:3px double #000;padding-bottom:8px;margin-bottom:4px">TradeAutoX Deal Sheet</h1>
<p style="color:#333">${date}</p>
<table style="width:100%;border-collapse:collapse;margin:16px 0">
<tr><td style="padding:6px 8px;border:1px solid #999"><strong>Vehicle</strong></td><td style="padding:6px 8px;border:1px solid #999">${vehicle}</td></tr>
${listing.vin ? `<tr><td style="padding:6px 8px;border:1px solid #999"><strong>VIN</strong></td><td style="padding:6px 8px;border:1px solid #999">${listing.vin}</td></tr>` : ''}
${listing.mileage ? `<tr><td style="padding:6px 8px;border:1px solid #999"><strong>Mileage</strong></td><td style="padding:6px 8px;border:1px solid #999">${Number(listing.mileage).toLocaleString('en-US')} mi</td></tr>` : ''}
<tr><td style="padding:6px 8px;border:1px solid #999"><strong>Price</strong></td><td style="padding:6px 8px;border:1px solid #999">${price}</td></tr>
<tr><td style="padding:6px 8px;border:1px solid #999"><strong>Payment</strong></td><td style="padding:6px 8px;border:1px solid #999">${methodLabel}</td></tr>
</table>
<h2 style="font-size:17px;margin:20px 0 6px">Seller</h2>
<p style="margin:0 0 16px;line-height:1.5">${partyLines(seller)}</p>
<h2 style="font-size:17px;margin:20px 0 6px">Buyer</h2>
<p style="margin:0 0 16px;line-height:1.5">${partyLines(buyer)}</p>
<p style="border:2px solid #000;padding:10px 12px"><strong>When the buyer arrives, ask for: ${seller.contact_name}</strong>${seller.phone ? ` — ${seller.phone}` : ''}</p>
<h2 style="font-size:17px;margin:20px 0 6px">What happens next</h2>
<ul style="line-height:1.6">
<li><strong>Seller:</strong> pull the car and mark it sold on your TradeAutoX dashboard.</li>
<li><strong>Buyer:</strong> ${method === 'wire' ? 'send the wire to the seller and arrange pickup.' : 'bring the check when you pick the car up.'}</li>
</ul>
<p style="color:#333">Print this email for your records. TradeAutoX is a pure venue — the sale is directly between buyer and seller, as-is.</p>
</div>`,
  });
  return { subject, text, html };
}

// Notice to the buyer when a seller cancels a pending purchase intent and puts
// the listing back online — e.g. under the 3-day buyer-silence rule in §5.
function intentCancelledEmail({ seller, buyer, listing }) {
  const vehicle = `${listing.year} ${listing.make} ${listing.model}${listing.trim ? ' ' + listing.trim : ''}`;
  const subject = `TradeAutoX: ${vehicle} is back on the market`;
  const text =
`Hi ${buyer.contact_name},

The seller (${seller.dealership_name}) has cancelled the pending sale for the ${vehicle} and put it back online.

Per the TradeAutoX terms (§5), a seller may cancel a purchase intent and relist the vehicle if they have not heard from the buyer within 3 days of the intent.

TradeAutoX is a pure venue — the sale is directly between buyer and seller, as-is.`;
  const html = brandedEmail({
    bodyHtml:
`<p style="${BODY_P}">Hi ${buyer.contact_name},</p>
<p style="${BODY_P}">The seller (<strong style="color:#ffffff;">${seller.dealership_name}</strong>) has cancelled the pending sale for the <strong style="color:#ffffff;">${vehicle}</strong> and put it back online.</p>
<p style="${BODY_P}">Per the TradeAutoX terms (§5), a seller may cancel a purchase intent and relist the vehicle if they have not heard from the buyer within 3 days of the intent.</p>
<p style="${BODY_P_LAST}">TradeAutoX is a pure venue — the sale is directly between buyer and seller, as-is.</p>`,
  });
  return { subject, text, html };
}

// Email verification link sent at signup. The dealer clicks it to prove
// the address works; until then they can't sign in and their application
// shows in the admin queue as unverified.
function verificationEmail(dealer, token) {
  const link = `${baseUrl()}/verify-email?token=${token}`;
  const subject = 'Verify your email — TradeAutoX application';
  const text =
`Hi ${dealer.contact_name},

Thanks for applying to TradeAutoX. Click the link below to verify this email address — it confirms we can reach you about your application:

${link}

The link expires in 24 hours. If you didn't apply for TradeAutoX, ignore this email.

— TradeAutoX`;
  const html = brandedEmail({
    title: 'Verify your email',
    bodyHtml:
`<p style="${BODY_P}">Hi ${dealer.contact_name},</p>
<p style="${BODY_P}">Thanks for applying to TradeAutoX. Click the link below to verify this email address — it confirms we can reach you about your application:</p>
<p style="${BODY_P}"><a href="${link}" style="${BODY_BTN}">Verify my email</a></p>
<p style="${BODY_P}word-break:break-all;">Or paste this link into your browser:<br><a href="${link}" style="${BODY_LINK}">${link}</a></p>
<p style="${BODY_P}">The link expires in 24 hours. If you didn't apply for TradeAutoX, ignore this email.</p>
<p style="${BODY_P_LAST}">— TradeAutoX</p>`,
  });
  return { subject, text, html };
}

// "Still available?" nudge: a listing has sat on the board for 30 days
// with no seller confirmation. The seller confirms from the listing page
// (or their dashboard); silence for 7 more days hides the listing.
// `suggestion` (from board comps only) adds a price line when the market
// median sits below the asking price; null means no honest number exists,
// so the nudge goes out without one.
function staleNudgeEmail({ dealer, listing, suggestion = null }) {
  const vehicle = `${listing.year} ${listing.make} ${listing.model}`;
  const link = `${baseUrl()}/listings/${listing.id}`;
  const subject = `Still available? Your ${vehicle} has been on TradeAutoX for 30 days`;
  const priceLine = suggestion
    ? `\nSuggested price: $${Number(suggestion.price).toLocaleString('en-US')} — that's the middle price of ${suggestion.compCount} similar ${listing.make} ${listing.model}s on TradeAutoX (model years ${suggestion.yearMin}–${suggestion.yearMax}, listed or sold). Your asking price is $${Number(listing.price).toLocaleString('en-US')}.\n`
    : '';
  const priceHtml = suggestion
    ? `<p style="${BODY_P}"><strong style="color:#ffffff;">Suggested price: $${Number(suggestion.price).toLocaleString('en-US')}</strong> — that's the middle price of ${suggestion.compCount} similar ${listing.make} ${listing.model}s on TradeAutoX (model years ${suggestion.yearMin}–${suggestion.yearMax}, listed or sold). Your asking price is $${Number(listing.price).toLocaleString('en-US')}.</p>`
    : '';
  const text =
`Hi ${dealer.contact_name},

Your ${vehicle} (asking $${Number(listing.price).toLocaleString('en-US')}) has been on the TradeAutoX board for over 30 days.
${priceLine}
If it's still available, click below to confirm — that keeps it live for another 30 days:

${link}

If it's sold, mark it sold from your dashboard; if it's no longer available, remove it. If we don't hear from you in 7 days, we'll hide the listing from the board — you can put it back anytime from your dashboard.

— TradeAutoX`;
  const html = brandedEmail({
    title: 'Still available?',
    bodyHtml:
`<p style="${BODY_P}">Hi ${dealer.contact_name},</p>
<p style="${BODY_P}">Your <strong style="color:#ffffff;">${vehicle}</strong> (asking $${Number(listing.price).toLocaleString('en-US')}) has been on the TradeAutoX board for over 30 days.</p>
${priceHtml}
<p style="${BODY_P}">If it's still available, <a href="${link}" style="${BODY_LINK}">click here to confirm</a> — that keeps it live for another 30 days.</p>
<p style="${BODY_P}">If it's sold, mark it sold from your dashboard; if it's no longer available, remove it. If we don't hear from you in 7 days, we'll hide the listing from the board — you can put it back anytime from your dashboard.</p>
<p style="${BODY_P_LAST}">— TradeAutoX</p>`,
  });
  return { subject, text, html };
}

// The 7-day silence window passed: the listing is hidden from the board.
// The seller puts it back with one click (Relist) from their dashboard.
function listingExpiredEmail({ dealer, listing }) {
  const vehicle = `${listing.year} ${listing.make} ${listing.model}`;
  const subject = `Your ${vehicle} was hidden from the TradeAutoX board`;
  const text =
`Hi ${dealer.contact_name},

We asked a week ago whether your ${vehicle} (asking $${Number(listing.price).toLocaleString('en-US')}) was still available and didn't hear back, so we've hidden it from the TradeAutoX board to keep the board honest.

Nothing is deleted — put it back anytime from your dashboard (Relist), or list it again if the details changed.

— TradeAutoX`;
  const html = brandedEmail({
    title: 'Listing hidden',
    bodyHtml:
`<p style="${BODY_P}">Hi ${dealer.contact_name},</p>
<p style="${BODY_P}">We asked a week ago whether your <strong style="color:#ffffff;">${vehicle}</strong> (asking $${Number(listing.price).toLocaleString('en-US')}) was still available and didn't hear back, so we've hidden it from the board to keep the board honest.</p>
<p style="${BODY_P_LAST}">Nothing is deleted — put it back anytime from your dashboard (Relist), or list it again if the details changed.</p>
<p style="margin:16px 0 0;${BODY_TEXT}">— TradeAutoX</p>`,
  });
  return { subject, text, html };
}

// One-time temporary password, issued by an admin for a reset request.
// Same subject/recipient/text as the inline version it replaces — only the
// HTML body is new, so the dealer gets the branded version in Gmail.
function tempPasswordEmail(reset, tempPassword) {
  const link = `${baseUrl()}/login`;
  const subject = 'Your TradeAutoX temporary password';
  const text =
`Hi ${reset.contact_name},

Your temporary TradeAutoX password is:

${tempPassword}

Log in at ${link} and you'll be asked to choose a new password.

— TradeAutoX`;
  const html = brandedEmail({
    title: 'Your temporary password',
    bodyHtml:
`<p style="${BODY_P}">Hi ${reset.contact_name},</p>
<p style="${BODY_P}">Your temporary TradeAutoX password is:</p>
<p style="margin:0 0 16px;"><code style="font-family:ui-monospace, &quot;SF Mono&quot;, Menlo, monospace;font-size:19px;font-weight:700;background:rgba(0,0,0,0.45);border:1px dashed #8a6d1f;color:#ffb020;padding:11px 16px;border-radius:10px;letter-spacing:0.06em;">${tempPassword}</code></p>
<p style="${BODY_P}"><a href="${link}" style="${BODY_BTN}">Log in</a></p>
<p style="${BODY_P_LAST}">You'll be asked to choose a new password when you sign in.</p>`,
  });
  return { subject, text, html };
}

module.exports = { mailConfigured, sendMail, welcomeEmail, paymentProblemEmail, auctionAlertEmail, auctionWonEmail, auctionSoldEmail, dealSheetEmail, intentCancelledEmail, wantMatchEmail, sellerWantMatchEmail, verificationEmail, staleNudgeEmail, listingExpiredEmail, tempPasswordEmail };
