const express = require('express');
const db = require('../db');
const { requireMember } = require('../lib/auth');
const { wantLabel, wantedBoard } = require('../lib/wants');

const router = express.Router();

// Wants — the dealer's private wish list. Its own page (Dec 5, 2026);
// forms still POST to the /dashboard/wants handlers, which redirect
// back here when the referer is /wants.
router.get('/', requireMember, (req, res) => {
  const dealer = db.getDealerById(req.session.dealerId);
  if (!dealer) { req.session.destroy(() => res.redirect('/login')); return; }
  res.render('wants', {
    dealer,
    wants: db.listWants(dealer.id).map((w) => ({ ...w, label: wantLabel(w) })),
    wanted: wantedBoard(),
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
});

module.exports = router;
