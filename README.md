# Shamit Makeup Artist Studio

Responsive makeup-artist portfolio and admin studio. Includes the supplied original logo, profile photo, and portfolio images.

## Included
- Original frontend (`static/app.js`, `static/styles.css`) and all supplied JPEG assets.
- Flask-compatible Vercel entry point (`app.py`, `vercel_app.py`).
- Neon PostgreSQL support and local SQLite development.
- Signed stateless admin sessions suitable for serverless instances.
- Vercel Blob support for persistent admin uploads.

## Deploy to Vercel
1. Upload the contents of this folder to a new GitHub repository (files at repository root).
2. Import the repository into Vercel. Use Root Directory `.`.
3. Add Environment Variables in Vercel (Production):
   - `DATABASE_URL`: Neon PostgreSQL pooled connection string for your intended branch/database.
   - `SESSION_SECRET`: unique random string of at least 32 characters.
   - `COOKIE_SECURE`: `1`.
   - `BLOB_READ_WRITE_TOKEN`: connect a Vercel Blob store and add its read-write token if admin uploads are needed.
4. Redeploy after saving environment variables.
5. Check `/api/health` and `/api/state`.

## Database and admin
The first database-backed API request creates the schema and seeds the studio settings, services, categories and included gallery photos. No database password is stored in this repository.
No default admin password is included. Create the first admin account in an environment with the same `DATABASE_URL`:
`python reset_admin_password.py`
Use a unique password of at least 12 characters.

## Local development
Python 3.10+:
```bash
python -m venv .venv
# Windows: .venv\\Scripts\\activate
# macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
python app.py
```
Open http://127.0.0.1:8000.

## Important
- Never commit `.env`, credentials, database dumps, or tokens.
- Vercel's filesystem is read-only/ephemeral. Admin uploads on Vercel require Vercel Blob.
- All supplied original JPEG portfolio assets are retained in `static/uploads/`.
