// The plain-language message shown when a locked-out login is attempted.
// Minutes are rounded up so the dealer never sees "0 minutes".
function lockoutMessage(lockedUntil) {
  const mins = Math.max(1, Math.ceil((new Date(lockedUntil).getTime() - Date.now()) / 60000));
  return `Too many wrong tries — this login is locked for ${mins} more minute${mins === 1 ? '' : 's'}. Try again then.`;
}

// Serialize login attempts for one account (normalized email + kind) in
// this process. Without this, a batch of concurrent guesses all pass the
// isLoginLocked() check before any of them records a failure — bcrypt is
// slow enough that dozens of tries fit in that window — so the 5-attempt
// lockout only ever stopped sequential guessing. Chaining each attempt
// behind the previous one for the same account means attempt six re-checks
// the lock only after attempt five has recorded the failure that trips it.
// Different accounts never wait on each other. In-process only: this holds
// for the single Railway process the app runs as; running multiple
// instances would need the lockout check-and-record made atomic in the DB.
const loginChains = new Map();

function serializeLoginAttempt(email, kind, fn) {
  const key = kind + '\0' + String(email || '').trim().toLowerCase();
  const prior = loginChains.get(key) || Promise.resolve();
  const result = prior.then(() => fn());
  // The chain tail never rejects, so one failed attempt (or a thrown
  // handler) can't poison the attempts queued behind it. The caller still
  // sees the real rejection via `result`.
  const tail = result.then(() => {}, () => {});
  loginChains.set(key, tail);
  tail.then(() => {
    if (loginChains.get(key) === tail) loginChains.delete(key);
  });
  return result;
}

module.exports = { lockoutMessage, serializeLoginAttempt };
