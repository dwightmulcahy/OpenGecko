# Player accounts (guest or registered)

OpenGecko supports passwordless, email-verified player accounts, the same way Qwixx AI does. Registered players keep their trainer progress (graded hands, rating, street/position/pot-type stats and leaks) on the server and see it on any device. Guests keep progress for the current browser session only.

Without SMTP settings nothing changes: there is no welcome dialog, and progress stays in each browser as before. The offline edition always works this way.

## Configure SMTP

Create a local `.env` file next to `compose.yaml` (never commit it):

```dotenv
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=your.address@gmail.com
SMTP_PASS=your-gmail-app-password
# SMTP_FROM=your.address@gmail.com   # defaults to SMTP_USER
OPENGECKO_COOKIE_SECURE=true
```

- Mail goes over authenticated SMTP with STARTTLS on port 587 (port 465 uses implicit TLS).
- For Gmail, `SMTP_PASS` must be a Google App Password, not your account password.
- Set `OPENGECKO_COOKIE_SECURE=true` when the app is served over HTTPS. Leave it false only for local HTTP development. Never expose sign-in over plain HTTP.
- Restart after changing `.env`: `docker compose up -d --force-recreate`. The log says `listening on :8080 (player accounts on)` when email is configured.

## How it works

- **First visit in a browser session:** a welcome dialog offers **Guest play** or **Register / Sign in**.
- **Signing in:**
  - New players enter an email and a display name and get a six-digit code. Existing players only need their email.
  - Codes expire in 10 minutes, and each email may ask for another after 60 seconds.
  - Five wrong guesses void the code.
  - Sign-ins last 30 days, in an HttpOnly, SameSite=Lax cookie.
- **First sign-in:** if this browser already has progress from before, OpenGecko offers to add it to the new account.
- **Signed in:** progress is saved to the server shortly after each graded hand. The header shows your name and **Sign out**.
- **What stays in the browser:** saved hand history (replays), the review queue and edited preflop charts.

## Storage

Accounts live in SQLite at `$DATA_DIR/players.sqlite3`. `DATA_DIR` is `/data` in the container: `compose.yaml` mounts the named volume `opengecko-data` there, and `compose.qnap.yaml` mounts `QNAP_DATA_DIR`. Rebuilding the image doesn't touch it.

The database stores emails, display names, hashed codes, hashed session tokens and each player's progress. It stores no passwords.

## Development

`MAIL_TRANSPORT=log` prints emails, codes included, to the server log instead of sending them. Use it for local development and tests only:

```bash
npm run build:web
PUBLIC_DIR=dist/web DATA_DIR=./data MAIL_TRANSPORT=log node server.mjs
npm run test:server   # API tests (register, verify, stats, limits)
```
