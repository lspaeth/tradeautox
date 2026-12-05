const express = require('express');
const db = require('../db');
const { requireLogin, isOwnerSession, currentDealerUser, canSell, canBuy, accessLevel, accessLevelLabel } = require('../lib/auth');
const { stripeConfigured } = require('../lib/stripe');

const router = express.Router();

// Settings — the admin side of the dealership: business verification,
// address, live-auction alert opt-in, membership/billing, referrals, and
// employee logins. Moved off the dashboard (Dec 5, 2026) so the dashboard
// stays the working front door. Forms still POST to the /dashboard/*
// handlers, which redirect back here when the referer is /settings.
router.get('/', requireLogin, (req, res) => {
  const dealer = db.getDealerById(req.session.dealerId);
  if (!dealer) { req.session.destroy(() => res.redirect('/login')); return; }
  const employeeUser = currentDealerUser(req);
  const baseUrl = (process.env.BASE_URL || 'https://www.tradeautox.com').replace(/\/$/, '');
  const referralLink = dealer.member_number ? `${baseUrl}/signup?ref=${dealer.member_number}` : null;
  const myReferrals = dealer.member_number ? db.listReferralsByReferrer(dealer.id) : [];
  const referralCounts = {
    earned: myReferrals.filter((r) => r.status === 'earned').length,
    pending: myReferrals.filter((r) => r.status !== 'earned').length,
  };
  res.render('settings', {
    dealer,
    tradePartners: db.listTradePartners(dealer.id),
    referralLink,
    myReferrals,
    referralCounts,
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
});

module.exports = router;
