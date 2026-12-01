/**
 * JWT auth middleware.
 * The token only identifies the user. Role and account status are read from the
 * database on every request, so suspending, demoting or deleting an account takes
 * effect immediately.
 */

const jwt = require("jsonwebtoken");
const { jwtSecret } = require("../config");
const { queryOne } = require("../db");

async function auth(req, res, next) {
  const header = req.headers.authorization;
  const token = header && header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) {
    return res.status(401).json({ error: "No token" });
  }

  let payload;
  try {
    payload = jwt.verify(token, jwtSecret, { algorithms: ["HS256"] });
  } catch (e) {
    return res.status(401).json({ error: "Invalid token" });
  }

  try {
    const user = await queryOne(
      "SELECT id, email, name, role, verification_status FROM users WHERE id = $1",
      [payload.userId]
    );
    if (!user) return res.status(401).json({ error: "Invalid token" });
    req.userId = user.id;
    req.user = user;
    next();
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Authentication failed" });
  }
}

module.exports = { auth };
