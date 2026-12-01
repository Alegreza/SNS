/**
 * Controls what each viewer can learn about the author of a post or comment.
 */

const { query } = require("./db");

// For everyone except admins: never expose IPs, and hide who wrote anonymous items.
function publicView(row) {
  const view = { ...row, author_ip: null };
  if (row.is_anonymous) {
    view.author_name = "Anonymous";
    view.author_id = null;
  }
  return view;
}

// For admins only: adds the account name behind each item. Anonymous rows are stored
// with the name "Anonymous", so the real name has to come from the users table.
async function adminView(rows) {
  const ids = [...new Set(rows.map((r) => r.author_id).filter((id) => id != null))];
  if (!ids.length) return rows;
  const users = await query("SELECT id, name FROM users WHERE id = ANY($1::int[])", [ids]);
  const names = new Map(users.map((u) => [u.id, u.name]));
  return rows.map((r) => ({ ...r, real_author_name: names.get(r.author_id) || null }));
}

module.exports = { publicView, adminView };
