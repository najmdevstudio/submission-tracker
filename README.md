# AI Training Submission Tracker

A Node.js web app that tracks timed exercise submissions for the AI Training Program.

## Quick Deploy to Railway

1. Push this folder to a GitHub repository
2. Go to railway.app → New Project → Deploy from GitHub
3. Add environment variables:
   - `ADMIN_KEY` = your secret admin password
   - `DB_PATH` = `/data/tracker.db`
4. Add a Volume: Mount path = `/data`
5. Deploy — Railway gives you a public URL

## Local Development

```bash
npm install
cp .env.example .env
# Edit .env with your settings
node server.js
```

## Scoring Rules

| Action | Points |
|--------|--------|
| Valid on-time submission | +1 |
| Invalid/blank submission | -2 |
| Missed (no submission) | -1 |
| **Pass threshold** | **75% valid submissions** |

## URLs

- Student Portal: `/`
- Admin Panel: `/admin`
