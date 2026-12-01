/**
 * Resolves the visitor's IP address.
 */

// In production every request reaches the app through Render's Cloudflare edge,
// which sets CF-Connecting-IP itself and overwrites any value sent by the client.
// X-Forwarded-For is not used directly because clients can prepend fake entries.
function getClientIp(req) {
  if (process.env.NODE_ENV === "production") {
    const edgeIp = req.headers["cf-connecting-ip"];
    if (typeof edgeIp === "string" && edgeIp) return edgeIp.slice(0, 45);
  }
  return req.ip;
}

module.exports = { getClientIp };
