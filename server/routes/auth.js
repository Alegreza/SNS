/**
 * Auth routes: signup, login (email, Google), logout.
 */

const express = require("express");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const { OAuth2Client } = require("google-auth-library");
const { pool, queryOne } = require("../db");
const config = require("../config");
const { auth } = require("../middleware/auth");
const { LIMITS, PASSWORD_MIN, PASSWORD_MAX, EMAIL_PATTERN, USERNAME_PATTERN } = require("../validate");

// Roles a user may grant themselves at signup. "admin" is never client-assignable —
// admin accounts are only created by promoting an existing user directly in the DB.
const SELF_SIGNUP_ROLES = ["member", "mentor"];

const router = express.Router();

function signToken(user) {
  return jwt.sign({ userId: user.id }, config.jwtSecret, { algorithm: "HS256", expiresIn: config.jwtExpiresIn });
}

function userResponse(user) {
  return {
    id: user.id,
    email: user.email,
    username: user.username || null,
    name: user.name,
    role: user.role,
    verification_status: user.verification_status,
    created_at: user.created_at
  };
}

// --- Sign up (email) ---
router.post("/signup", async (req, res) => {
  try {
    const { password, role, acceptTerms } = req.body;
    const email = String(req.body.email || "").trim().toLowerCase();
    const name = String(req.body.name || "").trim();
    const usernameVal = String(req.body.username || "").trim() || null;

    if (!email || !password || !name || !role) {
      return res.status(400).json({ error: "Missing required fields: email, password, name, role" });
    }
    if (!SELF_SIGNUP_ROLES.includes(role)) {
      return res.status(400).json({ error: "Invalid role" });
    }
    if (acceptTerms !== true) {
      return res.status(400).json({ error: "You must be 13 or older and agree to the Terms of Service and Privacy Policy" });
    }
    if (email.length > LIMITS.email || !EMAIL_PATTERN.test(email)) {
      return res.status(400).json({ error: "Enter a valid email address" });
    }
    if (name.length > LIMITS.name) {
      return res.status(400).json({ error: `Name is limited to ${LIMITS.name} characters` });
    }
    if (typeof password !== "string" || password.length < PASSWORD_MIN || Buffer.byteLength(password) > PASSWORD_MAX) {
      return res.status(400).json({ error: `Password must be ${PASSWORD_MIN} to ${PASSWORD_MAX} characters` });
    }
    if (usernameVal && !USERNAME_PATTERN.test(usernameVal)) {
      return res.status(400).json({ error: "Username must be 3-30 letters, numbers, dots, dashes or underscores" });
    }

    const existing = await queryOne("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    if (existing) return res.status(409).json({ error: "Email already registered" });

    if (usernameVal) {
      const existingUser = await queryOne("SELECT id FROM users WHERE LOWER(username) = LOWER($1)", [usernameVal]);
      if (existingUser) return res.status(409).json({ error: "Username already taken" });
    }

    const hash = await bcrypt.hash(password, 10);

    const result = await pool.query(
      `INSERT INTO users (email, username, name, password_hash, role, terms_accepted_at)
       VALUES ($1, $2, $3, $4, $5, NOW()) RETURNING *`,
      [email, usernameVal, name, hash, role]
    );
    const user = result.rows[0];

    await pool.query(
      "INSERT INTO user_providers (user_id, provider, provider_user_id) VALUES ($1, 'email', $2)",
      [user.id, email]
    );

    const token = signToken(user);
    res.status(201).json({ user: userResponse(user), token });
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Signup failed" });
  }
});

// --- Login (email or username + password) ---
router.post("/login", async (req, res) => {
  try {
    const { login, password } = req.body;
    const identifier = String(login || req.body.email || "").trim();

    if (!identifier || typeof password !== "string" || !password) {
      return res.status(400).json({ error: "Email or username and password required" });
    }

    const user = await queryOne(
      "SELECT * FROM users WHERE LOWER(email) = LOWER($1) OR (username IS NOT NULL AND LOWER(username) = LOWER($1))",
      [identifier]
    );
    if (!user || !user.password_hash) {
      return res.status(401).json({ error: "Invalid email/username or password" });
    }

    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.status(401).json({ error: "Invalid email/username or password" });

    res.json({ user: userResponse(user), token: signToken(user) });
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Login failed" });
  }
});

// --- Sign up / Link (Google) ---
router.post("/google", async (req, res) => {
  try {
    const { id_token, name, username, role, acceptTerms } = req.body || {};

    if (!id_token) return res.status(400).json({ error: "id_token required" });
    if (!config.googleClientId) return res.status(503).json({ error: "Google sign-in not configured" });

    const client = new OAuth2Client(config.googleClientId);
    const ticket = await client.verifyIdToken({ idToken: id_token, audience: config.googleClientId });
    const payload = ticket.getPayload();
    const email = (payload.email || "").toLowerCase();
    const googleId = payload.sub;

    if (!email || !payload.email_verified) {
      return res.status(400).json({ error: "Google did not provide a verified email" });
    }

    let user = await queryOne("SELECT * FROM users WHERE email = $1", [email]);

    if (user) {
      const hasProvider = await queryOne(
        "SELECT id FROM user_providers WHERE user_id = $1 AND provider = 'google'", [user.id]
      );
      if (!hasProvider) {
        // Email signup does not prove ownership of the address, so whoever set that
        // password may not be this Google user. Do not merge the two automatically.
        if (user.password_hash) {
          return res.status(409).json({ error: "An account with this email already exists. Log in with your password." });
        }
        await pool.query(
          "INSERT INTO user_providers (user_id, provider, provider_user_id) VALUES ($1, 'google', $2)",
          [user.id, googleId]
        );
      }
      return res.json({ user: userResponse(user), token: signToken(user) });
    }

    if (!name || !role) {
      return res.status(400).json({ error: "New user: provide name and role", email, name_from_google: payload.name });
    }
    if (!SELF_SIGNUP_ROLES.includes(role)) {
      return res.status(400).json({ error: "Invalid role" });
    }
    if (acceptTerms !== true) {
      return res.status(400).json({ error: "You must be 13 or older and agree to the Terms of Service and Privacy Policy" });
    }

    const usernameVal = username ? String(username).trim() : null;
    if (usernameVal && !USERNAME_PATTERN.test(usernameVal)) {
      return res.status(400).json({ error: "Username must be 3-30 letters, numbers, dots, dashes or underscores" });
    }
    if (usernameVal) {
      const existingUser = await queryOne("SELECT id FROM users WHERE LOWER(username) = LOWER($1)", [usernameVal]);
      if (existingUser) return res.status(409).json({ error: "Username already taken" });
    }

    const result = await pool.query(
      `INSERT INTO users (email, username, name, role, terms_accepted_at)
       VALUES ($1, $2, $3, $4, NOW()) RETURNING *`,
      [email, usernameVal || null, String(name || payload.name || "User").trim().slice(0, LIMITS.name), role]
    );
    user = result.rows[0];

    await pool.query(
      "INSERT INTO user_providers (user_id, provider, provider_user_id) VALUES ($1, 'google', $2)",
      [user.id, googleId]
    );

    res.status(201).json({ user: userResponse(user), token: signToken(user) });
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Google auth failed" });
  }
});

// --- Get current user ---
router.get("/me", auth, async (req, res) => {
  try {
    const user = await queryOne("SELECT * FROM users WHERE id = $1", [req.userId]);
    if (!user) return res.status(404).json({ error: "User not found" });
    res.json(userResponse(user));
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Failed to get user" });
  }
});

// --- Logout ---
router.post("/logout", (req, res) => {
  res.json({ ok: true });
});

module.exports = router;
