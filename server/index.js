/**
 * NEXTFOUND server: Express API + static frontend.
 * Run: node index.js (from server/) or npm start (from project root)
 */

require("dotenv").config({ path: require("path").join(__dirname, ".env") });
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const path = require("path");
const rateLimit = require("express-rate-limit");
const { ipKeyGenerator } = require("express-rate-limit");
const pino = require("pino");
const pinoHttp = require("pino-http");

const logger = pino({
  level: process.env.LOG_LEVEL || "info",
  transport: process.env.NODE_ENV !== "production"
    ? { target: "pino-pretty", options: { colorize: true } }
    : undefined
});
module.exports.logger = logger;

const config = require("./config");
const { initDb } = require("./db");
const { getClientIp } = require("./clientIp");
const authRoutes = require("./routes/auth");
const postRoutes = require("./routes/posts");
const adminRoutes = require("./routes/admin");
const commentRoutes = require("./routes/comments");
const notificationRoutes = require("./routes/notifications");

const app = express();

// Trust Render's proxy so req.ip reflects the real client IP
app.set("trust proxy", 1);

// CSP: script-src is kept strict (no unsafe-inline/unsafe-eval — that's where real
// XSS execution risk lives). style-src allows unsafe-inline as a deliberate trade-off:
// the app sets many dynamic inline styles via element.style.* throughout app.js, and
// refactoring all of those into stylesheet classes just for this is out of scope —
// CSS-only injection is a much lower-severity risk than script injection.
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "https://accounts.google.com"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://accounts.google.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:", "https://*.gstatic.com", "https://*.googleusercontent.com"],
      connectSrc: ["'self'", "https://accounts.google.com"],
      frameSrc: ["'self'", "https://accounts.google.com"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      // Only for the HTTPS deployment. Safari would otherwise upgrade local
      // http://localhost assets to HTTPS and show a blank page.
      upgradeInsecureRequests: process.env.NODE_ENV === "production" ? [] : null
    }
  },
  // The Google Identity Services script isn't COEP-compatible, and its sign-in popup
  // relies on window.opener access, which strict same-origin COOP breaks.
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" }
}));

const allowedOrigins = [
  "https://cksns.live",
  "https://www.cksns.live",
  "http://localhost:3000"
];
// Browsers send an Origin header even on same-origin POSTs. The site's own pages are
// always accepted, whatever domain serves them; other origins must be listed above.
function isSameOrigin(origin, host) {
  try { return new URL(origin).host === host; } catch (e) { return false; }
}
app.use(cors((req, callback) => {
  const origin = req.headers.origin;
  if (!origin || allowedOrigins.includes(origin) || isSameOrigin(origin, req.headers.host)) {
    return callback(null, { origin: true, credentials: true });
  }
  const error = new Error("Not allowed by CORS");
  error.status = 403;
  callback(error);
}));
app.use(express.json());
app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === "/api/health" } }));

// Rate limiting, counted per visitor IP. The general limit has to leave room for
// notification polling (60 requests per 15 minutes) and for people sharing an IP.
function makeLimiter(limit, extra) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(getClientIp(req)),
    message: { error: "Too many requests. Please wait a few minutes and try again." },
    ...extra
  });
}
app.use("/api", makeLimiter(1000));
// Password guessing: only failed attempts count.
app.use(["/api/auth/login", "/api/auth/google"], makeLimiter(20, { skipSuccessfulRequests: true }));
// Mass account creation.
app.use("/api/auth/signup", makeLimiter(20));

// API routes
app.use("/api/auth", authRoutes);
app.use("/api", postRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/posts/:id/comments", commentRoutes);
app.use("/api/notifications", notificationRoutes);

// Health check
app.get("/api/health", (_, res) => res.json({ ok: true }));

// Static files. Only the frontend is public; never serve the repository root, which
// holds server code, documentation and local data.
const projectRoot = path.join(__dirname, "..");
const indexFile = path.join(projectRoot, "index.html");
app.use("/src", express.static(path.join(projectRoot, "src"), { dotfiles: "ignore", index: false }));

// Legal pages are plain HTML files in /legal, served at short URLs.
const legalPages = { "/terms": "terms.html", "/privacy": "privacy.html", "/cookies": "cookies.html" };
app.get(Object.keys(legalPages).flatMap((p) => [p, p + "/"]), (req, res) => {
  res.sendFile(path.join(projectRoot, "legal", legalPages[req.path.replace(/\/$/, "")]));
});

// SPA fallback: serve index.html for page routes. Unknown API and asset paths are 404.
app.get("*", (req, res) => {
  if (req.path.startsWith("/api") || req.path.startsWith("/src/")) {
    return res.status(404).json({ error: "Not found" });
  }
  res.sendFile(indexFile);
});

// Last resort: log the error and reply without internal details.
app.use((err, req, res, next) => {
  req.log && req.log.error(err);
  if (res.headersSent) return next(err);
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  res.status(status).json({ error: status === 500 ? "Server error" : "Bad request" });
});

initDb()
  .then(() => {
    app.listen(config.port, () => {
      console.log(`NEXTFOUND server running at http://localhost:${config.port}`);
    });
  })
  .catch((err) => {
    console.error("DB init failed:", err);
    process.exit(1);
  });
