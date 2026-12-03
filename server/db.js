/**
 * PostgreSQL database setup (Supabase).
 * Exports: query(sql, params), queryOne(sql, params), run(sql, params), pool, initDb()
 */

const { Pool } = require("pg");
const bcrypt = require("bcrypt");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  // node-postgres defaults to no timeout at all here — an unreachable or
  // slow-to-wake database (e.g. a paused Supabase project) would otherwise
  // hang every request on the server indefinitely instead of failing fast.
  connectionTimeoutMillis: 10000
});

// Without a handler, a dropped idle connection would crash the whole process.
pool.on("error", (err) => console.error("Idle database connection error:", err.message));

async function query(sql, params) {
  const result = await pool.query(sql, params);
  return result.rows;
}

async function queryOne(sql, params) {
  const result = await pool.query(sql, params);
  return result.rows[0] || null;
}

async function run(sql, params) {
  return pool.query(sql, params);
}

// Runs a one-time upgrade exactly once and records it in schema_migrations.
async function runOnce(name, work) {
  const done = await queryOne("SELECT 1 FROM schema_migrations WHERE name = $1", [name]);
  if (done) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await work(client);
    await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// Upgrade for a database created by the earlier version of this app. Nothing is
// deleted: roles, types and sections are renamed, old columns and tables are left
// unused, and every board that already existed is archived (hidden from the site).
// To bring a board back: UPDATE spaces SET archived = FALSE WHERE id = '...';
async function migrateLegacySchema(client) {
  const legacy = await client.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'users' AND column_name = 'verification_method'`
  );
  if (!legacy.rowCount) return;

  await client.query(`
    ALTER TABLE users ALTER COLUMN verification_method DROP NOT NULL;
    ALTER TABLE users ALTER COLUMN verification_status SET DEFAULT 'approved';

    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
    UPDATE users SET role = 'member' WHERE role = 'student';
    UPDATE users SET role = 'mentor' WHERE role = 'teacher';
    ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('member','mentor','admin'));

    UPDATE posts SET author_role = 'member' WHERE author_role = 'student';
    UPDATE posts SET author_role = 'mentor' WHERE author_role = 'teacher';
    UPDATE comments SET author_role = 'member' WHERE author_role = 'student';
    UPDATE comments SET author_role = 'mentor' WHERE author_role = 'teacher';

    UPDATE posts SET section = 'Idea Pitches' WHERE section = 'Announcements & Assignments';
    UPDATE posts SET section = 'Feedback & Questions' WHERE section = 'Questions';
    UPDATE posts SET section = 'Anonymous Ideas' WHERE section = 'Anonymous / Vent';

    UPDATE spaces SET archived = TRUE;
    ALTER TABLE spaces DROP CONSTRAINT IF EXISTS spaces_type_check;
    UPDATE spaces SET type = 'theme' WHERE type = 'subject';
    UPDATE spaces SET type = 'community' WHERE type IN ('class','club');
    ALTER TABLE spaces ADD CONSTRAINT spaces_type_check CHECK (type IN ('industry','theme','community'));
  `);
}

// Supabase also exposes tables in the public schema through its web Data API. With
// row level security on and no policies, that API can read and write nothing. This
// server connects as the table owner, which row level security does not restrict.
async function lockDownDataApi() {
  const tables = await query(
    `SELECT tablename FROM pg_tables
     WHERE schemaname = current_schema() AND tableowner = current_user AND NOT rowsecurity
       AND tablename IN ('users','user_providers','uploads','spaces','posts','comments','user_spaces','notifications','schema_migrations')`
  );
  for (const t of tables) {
    await pool.query(`ALTER TABLE "${t.tablename}" ENABLE ROW LEVEL SECURITY`);
  }
}

// A database without an admin gets one. The password is ADMIN_PASSWORD when that is
// set to 12+ characters, and otherwise the default "admin".
async function seedAdmin() {
  const existing = await queryOne("SELECT password_hash FROM users WHERE email = $1", ["admin"]);

  if (!existing) {
    const configured = process.env.ADMIN_PASSWORD || "";
    if (configured && configured.length < 12) {
      console.warn("ADMIN_PASSWORD is shorter than 12 characters, so it was ignored.");
    }
    const password = configured.length >= 12 ? configured : "admin";
    const hash = await bcrypt.hash(password, 10);
    const result = await pool.query(
      `INSERT INTO users (email, name, password_hash, role, verification_status)
       VALUES ($1, $2, $3, 'admin', 'approved') RETURNING id`,
      ["admin", "Admin", hash]
    );
    await pool.query(
      "INSERT INTO user_providers (user_id, provider, provider_user_id) VALUES ($1, 'email', $2)",
      [result.rows[0].id, "admin"]
    );
  }

  const admin = await queryOne("SELECT password_hash FROM users WHERE email = $1", ["admin"]);
  if (admin && admin.password_hash && await bcrypt.compare("admin", admin.password_hash)) {
    console.warn(
      "\n⚠️  SECURITY WARNING: Admin account is using the default password 'admin'." +
      "\n   Anyone who knows it has full admin access. Change it before real use.\n"
    );
  }
}

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      username TEXT UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT,
      role TEXT NOT NULL CHECK(role IN ('member','mentor','admin')),
      verification_status TEXT NOT NULL DEFAULT 'approved' CHECK(verification_status IN ('pending','approved','rejected')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS user_providers (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL CHECK(provider IN ('google','email')),
      provider_user_id TEXT,
      UNIQUE(user_id, provider)
    );

    CREATE TABLE IF NOT EXISTS spaces (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK(type IN ('industry','theme','community')),
      name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS posts (
      id SERIAL PRIMARY KEY,
      space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      section TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      author_name TEXT NOT NULL,
      author_role TEXT NOT NULL,
      is_anonymous INTEGER NOT NULL DEFAULT 0,
      author_ip VARCHAR(45),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS comments (
      id SERIAL PRIMARY KEY,
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      author_name TEXT NOT NULL,
      author_role TEXT NOT NULL,
      is_anonymous INTEGER NOT NULL DEFAULT 0,
      content TEXT NOT NULL,
      author_ip VARCHAR(45),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Mentor board assignments (members can see every board)
    CREATE TABLE IF NOT EXISTS user_spaces (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id, space_id)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL DEFAULT 'comment',
      post_id INTEGER REFERENCES posts(id) ON DELETE CASCADE,
      actor_name TEXT NOT NULL,
      message TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
    CREATE INDEX IF NOT EXISTS idx_user_providers_user ON user_providers(user_id);
    CREATE INDEX IF NOT EXISTS idx_posts_space ON posts(space_id, section);
    CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read, created_at DESC);
  `);

  // Idempotent migrations for existing deployments
  await pool.query(`ALTER TABLE posts ADD COLUMN IF NOT EXISTS author_ip VARCHAR(45)`);
  await pool.query(`ALTER TABLE comments ADD COLUMN IF NOT EXISTS author_ip VARCHAR(45)`);
  // sections: JSON-stringified array of custom category names for this board.
  // NULL means "use the app's default sections" (see server/boards.js).
  await pool.query(`ALTER TABLE spaces ADD COLUMN IF NOT EXISTS sections TEXT`);
  // post_template: admin-editable default post content for this board's composer.
  // NULL means no template configured — the composer shows no "Use Template" button.
  await pool.query(`ALTER TABLE spaces ADD COLUMN IF NOT EXISTS post_template TEXT`);
  // terms_accepted_at: when the person agreed to the Terms and Privacy Policy at signup.
  // NULL for accounts created before the terms existed.
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ`);

  // archived: hidden from the whole site without deleting its posts.
  await pool.query(`ALTER TABLE spaces ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE`);
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);

  await runOnce("nextfound-idea-board", migrateLegacySchema);

  // Seed default boards
  const pitchTemplate = [
    "Problem:",
    "Target customer:",
    "Solution:",
    "How it makes money:",
    "What I need feedback on:"
  ].join("\n\n");
  const defaultSpaces = [
    { id: "general-ideas",      type: "community", name: "General Ideas"         },
    { id: "tech-software",      type: "industry",  name: "Tech & Software"       },
    { id: "consumer-lifestyle", type: "industry",  name: "Consumer & Lifestyle"  },
    { id: "social-impact",      type: "theme",     name: "Social Impact"         },
    { id: "founders-lounge",    type: "community", name: "Founders' Lounge"      },
  ];
  for (const s of defaultSpaces) {
    await pool.query(
      "INSERT INTO spaces (id, type, name, post_template) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING",
      [s.id, s.type, s.name, pitchTemplate]
    );
  }

  await seedAdmin();
  await lockDownDataApi();

  console.log("DB initialized");
}

module.exports = { pool, query, queryOne, run, initDb };
