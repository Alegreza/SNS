const express = require("express");
const router = express.Router();
const { pool, query, queryOne } = require("../db");
const { auth } = require("../middleware/auth");
const { activeUser } = require("../middleware/activeUser");
const { sanitizeText } = require("../sanitize");
const { MEMBERS_ONLY_SECTIONS, parseSpaceRow, findAccessibleBoard } = require("../boards");
const { publicView, adminView } = require("../visibility");
const { LIMITS, toInt, toId } = require("../validate");
const { getClientIp } = require("../clientIp");

function present(rows, user) {
  return user.role === "admin" ? adminView(rows) : rows.map(publicView);
}

// Boards listed for this user: mentors see assigned boards, everyone else sees all.
function listBoards(user) {
  if (user.role === "mentor") {
    return query(
      `SELECT s.* FROM spaces s
       INNER JOIN user_spaces us ON us.space_id = s.id
       WHERE us.user_id = $1 AND NOT s.archived
       ORDER BY s.type, s.name`,
      [user.id]
    );
  }
  return query("SELECT * FROM spaces WHERE NOT archived ORDER BY type, name");
}

// GET /api/spaces
router.get("/spaces", auth, async (req, res) => {
  try {
    const rows = await listBoards(req.user);
    res.json(rows.map(parseSpaceRow));
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Failed to load boards" });
  }
});

// GET /api/posts?spaceId=&section=&limit=&offset=
router.get("/posts", auth, async (req, res) => {
  try {
    const { spaceId, section } = req.query;
    if (!spaceId) return res.status(400).json({ error: "spaceId required" });
    if (!(await findAccessibleBoard(req.user, String(spaceId)))) {
      return res.status(404).json({ error: "Board not found" });
    }

    let sql = "SELECT * FROM posts WHERE space_id = $1";
    const params = [String(spaceId)];

    if (section) {
      params.push(String(section));
      sql += ` AND section = $${params.length}`;
    }

    params.push(toInt(req.query.limit, 30, 1, 100));
    params.push(toInt(req.query.offset, 0, 0, 100000));
    sql += ` ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`;

    const posts = await query(sql, params);
    res.json(await present(posts, req.user));
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Failed to load posts" });
  }
});

// GET /api/posts/feed
router.get("/posts/feed", auth, async (req, res) => {
  try {
    const spaceIds = (await listBoards(req.user)).map((s) => s.id);
    if (!spaceIds.length) return res.json([]);

    const posts = await query(
      "SELECT * FROM posts WHERE space_id = ANY($1::text[]) ORDER BY created_at DESC LIMIT 20",
      [spaceIds]
    );
    res.json(await present(posts, req.user));
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Failed to load feed" });
  }
});

// POST /api/posts
router.post("/posts", auth, activeUser, async (req, res) => {
  try {
    const { spaceId, section, isAnonymous } = req.body;
    const title = sanitizeText(req.body.title);
    const content = sanitizeText(req.body.content);

    if (!spaceId || !section || !title || !content) {
      return res.status(400).json({ error: "spaceId, section, title, content required" });
    }
    if (title.length > LIMITS.title || content.length > LIMITS.content) {
      return res.status(400).json({ error: `Title is limited to ${LIMITS.title} characters and content to ${LIMITS.content}` });
    }

    const board = await findAccessibleBoard(req.user, String(spaceId));
    if (!board) return res.status(404).json({ error: "Board not found" });

    if (!parseSpaceRow(board).sections.includes(section)) {
      return res.status(400).json({ error: "Invalid section" });
    }
    if (MEMBERS_ONLY_SECTIONS.includes(section) && req.user.role === "mentor") {
      return res.status(403).json({ error: "Mentors cannot post in this section" });
    }

    const anonymous = isAnonymous ? 1 : 0;
    const authorName = isAnonymous ? "Anonymous" : req.user.name;

    const result = await pool.query(
      `INSERT INTO posts (space_id, section, title, content, author_id, author_name, author_role, is_anonymous, author_ip)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [board.id, section, title, content, req.user.id, authorName, req.user.role, anonymous, getClientIp(req)]
    );

    req.log && req.log.info({ event: "post_created", postId: result.rows[0].id, userId: req.user.id, spaceId: board.id, section, isAnonymous: anonymous });
    const [post] = await present(result.rows, req.user);
    res.status(201).json(post);
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Failed to create post" });
  }
});

// DELETE /api/posts/:id
router.delete("/posts/:id", auth, async (req, res) => {
  try {
    const postId = toId(req.params.id);
    const post = postId && await queryOne("SELECT * FROM posts WHERE id = $1", [postId]);
    if (!post) return res.status(404).json({ error: "Post not found" });

    if (post.author_id !== req.user.id && req.user.role !== "admin") {
      return res.status(403).json({ error: "Not authorized" });
    }

    await pool.query("DELETE FROM posts WHERE id = $1", [postId]);
    req.log && req.log.info({ event: "post_deleted", postId, byUserId: req.user.id });
    res.json({ ok: true });
  } catch (e) {
    req.log && req.log.error(e);
    res.status(500).json({ error: "Failed to delete post" });
  }
});

module.exports = router;
