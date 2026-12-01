/**
 * Admin routes: user management, post oversight, board-mentor assignment.
 * All routes require admin role.
 */

const express = require("express");
const router = express.Router();
const { pool, query, queryOne } = require("../db");
const { auth } = require("../middleware/auth");
const { adminAuth } = require("../middleware/adminAuth");
const { sanitizeText } = require("../sanitize");
const { DEFAULT_SECTIONS, BOARD_TYPES, parseSpaceRow } = require("../boards");
const { adminView } = require("../visibility");
const { LIMITS, toInt, toId } = require("../validate");

router.use(auth, adminAuth);

router.param("id", (req, res, next, value) => (toId(value) ? next() : res.status(404).json({ error: "Not found" })));
router.param("userId", (req, res, next, value) => (toId(value) ? next() : res.status(404).json({ error: "Not found" })));

// ── Users ──────────────────────────────────────────────────────────────────

// GET /api/admin/users?status=pending|approved|rejected|all
router.get("/users", async (req, res) => {
  try {
    const { status = "all" } = req.query;
    let sql = `
      SELECT id, email, username, name, role, verification_status, created_at
      FROM users
    `;
    const params = [];
    if (status !== "all") {
      params.push(status);
      sql += ` WHERE verification_status = $1`;
    }
    sql += " ORDER BY created_at DESC";
    res.json(await query(sql, params));
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Failed to load users" });
  }
});

// PATCH /api/admin/users/:id/verify
router.patch("/users/:id/verify", async (req, res) => {
  try {
    const { status } = req.body;
    if (!["approved", "rejected"].includes(status)) {
      return res.status(400).json({ error: "status must be 'approved' or 'rejected'" });
    }

    if (Number(req.params.id) === req.user.id) {
      return res.status(400).json({ error: "You cannot change your own account status" });
    }
    const user = await queryOne("SELECT id, email FROM users WHERE id = $1", [req.params.id]);
    if (!user) return res.status(404).json({ error: "User not found" });

    await pool.query(
      "UPDATE users SET verification_status = $1, updated_at = NOW() WHERE id = $2",
      [status, req.params.id]
    );
    req.log && req.log.info({ event: "admin_verify_user", targetUserId: Number(req.params.id), status, byAdminId: req.user.id });
    res.json({ ok: true, id: Number(req.params.id), verification_status: status });
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Failed to update user" });
  }
});

// PATCH /api/admin/users/:id — edit role
router.patch("/users/:id", async (req, res) => {
  try {
    const { role } = req.body;
    const validRoles = ["member", "mentor", "admin"];
    if (!validRoles.includes(role)) {
      return res.status(400).json({ error: "role must be one of: " + validRoles.join(", ") });
    }

    if (Number(req.params.id) === req.user.id && role !== "admin") {
      return res.status(400).json({ error: "You cannot remove your own admin role" });
    }
    const user = await queryOne("SELECT id FROM users WHERE id = $1", [req.params.id]);
    if (!user) return res.status(404).json({ error: "User not found" });

    await pool.query("UPDATE users SET role = $1, updated_at = NOW() WHERE id = $2", [role, req.params.id]);
    req.log && req.log.info({ event: "admin_edit_user", targetUserId: Number(req.params.id), role, byAdminId: req.user.id });
    res.json({ ok: true, id: Number(req.params.id), role });
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Failed to update user" });
  }
});

// ── Posts (admin view: real authors + IPs for anonymous) ───────────────────

// GET /api/admin/posts?spaceId=&section=&limit=&offset=
router.get("/posts", async (req, res) => {
  try {
    const { spaceId, section } = req.query;
    let sql = "SELECT * FROM posts";
    const params = [];

    if (spaceId) {
      params.push(spaceId);
      sql += ` WHERE space_id = $${params.length}`;
      if (section) {
        params.push(section);
        sql += ` AND section = $${params.length}`;
      }
    } else if (section) {
      params.push(section);
      sql += ` WHERE section = $${params.length}`;
    }

    params.push(toInt(req.query.limit, 50, 1, 200));
    params.push(toInt(req.query.offset, 0, 0, 100000));
    sql += ` ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`;

    // Admin gets full data including real author + IP for anonymous posts
    res.json(await adminView(await query(sql, params)));
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Failed to load posts" });
  }
});

// DELETE /api/admin/posts/:id
router.delete("/posts/:id", async (req, res) => {
  try {
    const post = await queryOne("SELECT id, title, author_id FROM posts WHERE id = $1", [req.params.id]);
    if (!post) return res.status(404).json({ error: "Post not found" });

    await pool.query("DELETE FROM posts WHERE id = $1", [req.params.id]);
    req.log && req.log.info({ event: "admin_delete_post", postId: Number(req.params.id), byAdminId: req.user.id });
    res.json({ ok: true });
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Failed to delete post" });
  }
});

// ── Board-Mentor Assignment ────────────────────────────────────────────────

function slugifyBoardName(name) {
  return String(name).toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "board";
}

// GET /api/admin/spaces — all boards with assigned mentor list
router.get("/spaces", async (req, res) => {
  try {
    const spaces = await query("SELECT * FROM spaces WHERE NOT archived ORDER BY type, name");
    const assignments = await query(
      `SELECT us.space_id, u.id, u.name, u.email
       FROM user_spaces us
       JOIN users u ON u.id = us.user_id
       WHERE u.role = 'mentor'`
    );
    const bySpace = {};
    assignments.forEach((a) => {
      if (!bySpace[a.space_id]) bySpace[a.space_id] = [];
      bySpace[a.space_id].push({ id: a.id, name: a.name, email: a.email });
    });
    res.json(spaces.map((s) => ({ ...parseSpaceRow(s), mentors: bySpace[s.id] || [] })));
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Failed to load spaces" });
  }
});

// POST /api/admin/spaces — create a new board, optionally with custom categories
router.post("/spaces", async (req, res) => {
  try {
    const { name, type, sections, postTemplate } = req.body;
    if (!name || !String(name).trim()) return res.status(400).json({ error: "name is required" });
    if (String(name).trim().length > LIMITS.name) {
      return res.status(400).json({ error: `name is limited to ${LIMITS.name} characters` });
    }
    if (!BOARD_TYPES.includes(type)) {
      return res.status(400).json({ error: "type must be one of: " + BOARD_TYPES.join(", ") });
    }

    let cleanedSections = null;
    if (Array.isArray(sections)) {
      cleanedSections = sections.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 8);
      if (!cleanedSections.length) cleanedSections = null;
    }
    const sectionsVal = cleanedSections ? JSON.stringify(cleanedSections) : null;

    const templateVal = postTemplate != null ? sanitizeText(postTemplate).slice(0, 5000) || null : null;

    const trimmedName = String(name).trim();
    let id = slugifyBoardName(trimmedName);
    let suffix = 1;
    while (await queryOne("SELECT id FROM spaces WHERE id = $1", [id])) {
      suffix += 1;
      id = `${slugifyBoardName(trimmedName)}-${suffix}`;
    }

    await pool.query(
      "INSERT INTO spaces (id, type, name, sections, post_template) VALUES ($1, $2, $3, $4, $5)",
      [id, type, trimmedName, sectionsVal, templateVal]
    );
    req.log && req.log.info({ event: "admin_create_space", spaceId: id, type, byAdminId: req.user.id });
    res.status(201).json({ id, type, name: trimmedName, sections: cleanedSections || DEFAULT_SECTIONS, post_template: templateVal, mentors: [] });
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Failed to create board" });
  }
});

// PATCH /api/admin/spaces/:spaceId/template — set or clear this board's default post template
router.patch("/spaces/:spaceId/template", async (req, res) => {
  try {
    const { spaceId } = req.params;
    const space = await queryOne("SELECT id FROM spaces WHERE id = $1", [spaceId]);
    if (!space) return res.status(404).json({ error: "Board not found" });

    const { template } = req.body;
    const templateVal = template != null ? sanitizeText(template).slice(0, 5000) || null : null;

    await pool.query("UPDATE spaces SET post_template = $1 WHERE id = $2", [templateVal, spaceId]);
    req.log && req.log.info({ event: "admin_set_space_template", spaceId, hasTemplate: !!templateVal, byAdminId: req.user.id });
    res.json({ ok: true, id: spaceId, post_template: templateVal });
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Failed to update template" });
  }
});

// PUT /api/admin/spaces/:spaceId/mentors/:userId — assign mentor
router.put("/spaces/:spaceId/mentors/:userId", async (req, res) => {
  try {
    const { spaceId, userId } = req.params;
    const user = await queryOne("SELECT id, role FROM users WHERE id = $1", [userId]);
    if (!user) return res.status(404).json({ error: "User not found" });
    if (user.role !== "mentor") return res.status(400).json({ error: "User is not a mentor" });

    await pool.query(
      "INSERT INTO user_spaces (user_id, space_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [userId, spaceId]
    );
    req.log && req.log.info({ event: "admin_assign_mentor", userId: Number(userId), spaceId, byAdminId: req.user.id });
    res.json({ ok: true });
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Failed to assign mentor" });
  }
});

// DELETE /api/admin/spaces/:spaceId/mentors/:userId — remove mentor
router.delete("/spaces/:spaceId/mentors/:userId", async (req, res) => {
  try {
    const { spaceId, userId } = req.params;
    await pool.query(
      "DELETE FROM user_spaces WHERE user_id = $1 AND space_id = $2",
      [userId, spaceId]
    );
    req.log && req.log.info({ event: "admin_remove_mentor", userId: Number(userId), spaceId, byAdminId: req.user.id });
    res.json({ ok: true });
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Failed to remove mentor" });
  }
});

module.exports = router;
