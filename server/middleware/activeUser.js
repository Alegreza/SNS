/**
 * Allows writes only for approved accounts. Must be used after auth middleware.
 */

function activeUser(req, res, next) {
  if (!req.user || req.user.verification_status !== "approved") {
    return res.status(403).json({ error: "Your account is not active, so you cannot post or comment" });
  }
  next();
}

module.exports = { activeUser };
