# NEXTFOUND

A community website for proposing business ideas and getting feedback on them. Sign up with **email** or **username**, or with **Google**. Post ideas to boards, comment on them, and get notified when someone responds. Ideas and comments can be posted anonymously.

Dense list-style feed, light/dark mode with a manual toggle, and a per-user accent color picker.

## Quick start (local)

```bash
npm run install:server
cp server/.env.example server/.env   # then fill in DATABASE_URL and JWT_SECRET
npm start
```

Open `http://localhost:3000`. The schema, migrations and default boards in `server/db.js` are applied automatically on boot.

A local PostgreSQL works if the connection string ends in `?sslmode=disable`.

### Admin account

A database without an admin gets an `admin` / `admin` account, and the server logs a warning while that password is in use. Set `ADMIN_PASSWORD` (12+ characters) before the first boot to use a different one. An existing admin keeps its password. There is no change-password screen yet.

## Deployment (Render)

The Render web service is connected to GitHub, so **pushing to `main` deploys automatically**. The current domain is `cksns.live`.

- **Build command:** `npm run install:server`
- **Start command:** `npm start`
- Env vars (set in Render's dashboard): `NODE_ENV=production`, `DATABASE_URL`, `JWT_SECRET`, `GOOGLE_CLIENT_ID`

The database is PostgreSQL on Supabase, not the Render database declared in `render.yaml`.

## Config

| Variable | Description |
|---|---|
| `PORT` | Server port (default 3000) |
| `DATABASE_URL` | Postgres connection string (required) |
| `JWT_SECRET` | Secret for JWT (required in production) |
| `JWT_EXPIRES_IN` | Token lifetime (default `30d`) |
| `GOOGLE_CLIENT_ID` | Google OAuth (optional, must match `src/auth-config.js`) |
| `ADMIN_PASSWORD` | Creates the admin account when none exists (12+ characters) |

## Project layout

```
├── server/
│   ├── index.js         # Express app, security headers, CORS, rate limiting
│   ├── config.js        # Config from env
│   ├── db.js            # Postgres schema, migrations, seeding
│   ├── boards.js        # Board types, default sections, access rules
│   ├── visibility.js    # What each viewer can see about authors
│   ├── validate.js      # Input limits
│   ├── clientIp.js      # Visitor IP resolution
│   ├── sanitize.js      # Server-side content sanitization (DOMPurify)
│   ├── routes/          # auth, posts, comments, admin, notifications
│   └── middleware/      # auth, adminAuth, activeUser
├── legal/               # Terms of Service, Privacy Policy and Cookies pages (static HTML)
├── src/                 # Frontend (app.js, styles.css, theme-init.js, favicon, config files)
├── index.html
└── render.yaml
```
