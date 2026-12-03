# NEXTFOUND — Project Context

NEXTFOUND is a community website for proposing business ideas and getting feedback on them. It reuses the skeleton of an earlier community app (auth, boards, posts, comments, notifications, anonymous posting, admin tools) and was repurposed in November 2026.

## Language Rule

**All code, UI text, comments, and documentation must be in English.**

## Tech Stack

- **Frontend**: Vanilla JS, no build step. Single file `src/app.js` (IIFE wrapper).
- **Backend**: Node.js + Express, port 3000
- **Database**: PostgreSQL via `pg` pool, hosted on Supabase. The `databases:` block in `render.yaml` is unused; the real `DATABASE_URL` is set in Render's dashboard.
- **Auth**: JWT (localStorage key `nextfound_token`) with email/username + password, and Google sign-in
- **Security**: `helmet` CSP (`server/index.js`), HTML stripped from post and comment content (`server/sanitize.js`)
- **Logging**: `pino` + `pino-http`. Use `req.log` in routes, not `console.*`.
- **Deploy**: Render free tier; pushing to `main` auto-deploys. Free tier spins down when idle.

## Domain

The live domain is still `cksns.live`. It remains in the CORS allowlist (`server/index.js`) and `README.md`. Do not change it until a new domain is actually connected. When it is, update all of these together: DNS, Render custom domain, CORS `allowedOrigins`, Google Cloud Console origins and redirect URIs, and `README.md`.

## Domain Model

- **Roles**: `member`, `mentor`, `admin`
  - Members and admins see every board
  - Mentors see only the boards assigned to them (`user_spaces`) and cannot post in Anonymous Ideas
- **Account status** (`users.verification_status`): new accounts are `approved`. Admins can set `rejected` (shown as "Suspended"). Only `approved` accounts can post or comment (`server/middleware/activeUser.js`); suspended accounts can still read.
- **Boards** (`spaces` table): types `industry`, `theme`, `community`; optional custom sections (JSON) and one post template per board
- **Default sections** (`server/boards.js`, mirrored in `src/app.js`): Idea Pitches / Feedback & Questions / Anonymous Ideas
- **Anonymous reveal**: only admins see the real author and IP. `author_ip` is PII and must never reach other users.
- **Signup roles** must stay limited to `member` and `mentor` (`SELF_SIGNUP_ROLES`). The DB constraint also allows `admin`.

## Design

- Concept: ideas are speech bubbles. Soft curves, pills and one asymmetric corner instead of hard rules. The Figma file "NEXTFOUND – Idea Board Design" holds the screens and a Motion spec.
- Colors are custom properties in `src/styles.css` (`:root`, plus dark mode). Violet is the default accent; the picker in Settings overrides `--color-primary` and friends on `<html>`. Never hard-code hex colors in components.
- Fonts: Bricolage Grotesque (headings) and Figtree (body), loaded from Google Fonts. Both hosts are allowed by the CSP.
- Motion: one orchestrated moment on the login screen (drifting blobs, floating idea bubbles that lean toward the cursor). Elsewhere motion answers an action: the tab pill slides (`slideIndicators()` in `app.js`), buttons squash, new posts pop in, replies expand, the notification badge bumps. `prefers-reduced-motion: reduce` turns it all off.
- The page is rebuilt on every `render()`, so CSS transitions between states do not run. Animate across renders with remembered state, as `slideIndicators()` does.

## Legal pages

`legal/terms.html`, `legal/privacy.html` and `legal/cookies.html` are static pages served at `/terms`, `/privacy` and `/cookies`. They describe what the app really does (IP storage, admin visibility of anonymous authors, Render, Supabase, Google, browser storage). Update them whenever that changes, and change the "Last updated" date. Signup requires `acceptTerms: true` and stores `users.terms_accepted_at`. The contact address is in the three pages.

## Security Rules (keep these true)

- Only `index.html` and `src/` are served. Never serve the repository root.
- `auth` loads role and status from the database on every request. The JWT carries only `userId`.
- Check board access with `findAccessibleBoard` (`server/boards.js`) before reading or writing posts or comments.
- Send posts and comments through `publicView` / `adminView` (`server/visibility.js`). Only admins receive IPs or real authors.
- Write routes use `activeUser`. Validate input with the limits in `server/validate.js`.
- Visitor IPs come from `getClientIp` (`server/clientIp.js`), which trusts `CF-Connecting-IP` in production because Render sits behind Cloudflare.
- Rate limits (`server/index.js`): 1000 API requests, 20 failed logins and 20 signups per IP per 15 minutes.
- Google sign-in does not auto-link to an account that has a password.
- The default `admin` / `admin` account is allowed, including in production, by owner decision (2026-12-01). A startup warning remains. `ADMIN_PASSWORD` overrides it when a new admin is created.
- Row level security is enabled on app tables so Supabase's Data API cannot access them. New tables must be added to `lockDownDataApi()`.
- Same-origin requests are always allowed; other origins must be in `allowedOrigins`.

## DB Schema

`users`, `user_providers`, `spaces` (with `archived`), `posts`, `comments`, `user_spaces`, `notifications`, `schema_migrations`. See `server/db.js`.

The database is on Supabase and is shared with the earlier app. A one-time migration renames old values, deletes nothing, and archives every board that existed before, which hides it and its posts from the site. Unused columns and the `uploads` table remain.

## Coding Conventions

- Frontend: no ES modules. DOM is built imperatively with the `el(tag, cls)` helper.
- State: `userState` + `appViewState`. API calls go through `apiCall(path, options)`.
- Backend: async/await with `query`, `queryOne`, `run` from `db.js`.
- All CSS colors are custom properties (`src/styles.css` `:root`) so dark mode works. Set `color` explicitly on form controls.
- `server/config.js` refuses to boot in production without `JWT_SECRET`.

## Known Limitations

- The default admin password is accepted in production (see Security Rules). The repository is public, so treat it as known to anyone.
- No password change or reset screen, and no email verification
- The JWT is stored in localStorage (mitigated by the CSP and HTML stripping)
- The database connection does not verify the server TLS certificate (`server/db.js`)
- Rate limit counters are in memory and reset on restart
- The Terms and Privacy Policy in `legal/` are plain-language drafts and have not had a legal review
- Accounts from the earlier site have no `terms_accepted_at` (they never saw the new terms)

## GPT Collaboration

- MCP server `openai-gpt` provides an `ask_gpt` tool for a second opinion
- Before starting work, ask GPT for design or architecture direction
- Get GPT review on significant decisions
