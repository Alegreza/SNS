/**
 * Input limits and helpers.
 */

const LIMITS = { name: 60, email: 254, username: 30, title: 150, content: 10000, comment: 3000 };
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 72; // bcrypt ignores anything past 72 bytes

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// No "@", so a username can never collide with another account's email at login.
const USERNAME_PATTERN = /^[A-Za-z0-9_.-]{3,30}$/;

function toInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// Parses a positive database id, or returns null.
function toId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n < 2147483647 ? n : null;
}

module.exports = { LIMITS, PASSWORD_MIN, PASSWORD_MAX, EMAIL_PATTERN, USERNAME_PATTERN, toInt, toId };
