# Job Search Tracker

A personal dashboard for your job hunt: applications and responses, study hours and what's left, and mock interviews with a schedule. It has a login, stores everything in a single SQLite file, and runs on your PC or on Render.

### 🚀 Live Demo

👉 **[Try the JOB_BUDDY](### 🚀 Live Demo

👉 **[Try the Enterprise AI Knowledge Assistant](https://enterprise-gpt-prk1.onrender.com)**
)**


## Features

- **Login**: create an account, sign in, change your password, and log out. Each account sees only its own data.
- **Dashboard**: applied, responded, response rate, interviews, offers, study done vs. left, mocks done, study streak, a "To do now" list, and charts (applications per week, status breakdown, study hours for 14 days, mock score trend).
- **Applications**: add, edit, and delete; change status inline; search and filter; days since applied; next-step dates; job link; CSV export.
- **Study**: topics with target hours (shows hours done and hours left per topic), a session log, and a total study goal.
- **Mock interviews**: schedule them, mark them done with a score and feedback, see what's upcoming, and get flagged when a past mock is still marked "Scheduled".
- **Settings**: study goal, applications goal, password change, CSV download.

## Run on your PC

You need **Python 3.10 or newer**. Check with `python --version` (on Mac or Linux, try `python3`).

```bash
cd job-tracker
python -m venv .venv
# Windows:          .venv\Scripts\activate
# Mac/Linux:        source .venv/bin/activate
pip install -r requirements.txt
python app.py
```

Open **http://127.0.0.1:5000**, click **Create an account**, and sign in.

Your data is stored in `data/tracker.db`. Copy that file to back everything up.

Optional: set a fixed secret so you stay logged in across restarts.
- Windows PowerShell: `$env:SECRET_KEY="a-long-random-string"`
- Mac/Linux: `export SECRET_KEY="a-long-random-string"`

## Deploy live on Render

1. Push this folder to a GitHub repository (create a new repo on github.com, then upload the files, or use `git init`, `git add .`, `git commit`, and `git push`).
2. Go to render.com, sign in, click **New → Blueprint**, and select the repository. Render reads `render.yaml`.
3. Click **Apply**. The first deploy takes a few minutes. Your URL looks like `https://job-tracker-xxxx.onrender.com`.
4. Open the URL, create your account, then in the Render dashboard set `ALLOW_REGISTRATION` to `0` and save. This stops strangers from signing up.

Notes:
- The disk costs extra. Without a persistent disk, Render's filesystem resets on each deploy and your data is lost.
- Keep a backup. Use the CSV export for applications, and download `tracker.db` from the Render shell if you want a full copy.

## Other hosting options

The app is a standard Flask app, so it runs anywhere that supports Python web apps: Railway, Fly.io, or a VPS. On any of them:
- start command: `gunicorn app:app --workers 1 --threads 4 --bind 0.0.0.0:$PORT`
- set `SECRET_KEY`, `COOKIE_SECURE=1`, `DATA_DIR` (a path on a persistent volume), and `ALLOW_REGISTRATION=0` once your account exists

## Project layout

```
app.py              Flask backend: auth, API, stats, CSV export, SQLite
static/index.html   Page shell (login, app, modal)
static/app.js       All front-end logic and charts
static/style.css    Styling (follows dark mode automatically)
requirements.txt    Python dependencies
render.yaml         Render deployment config
data/               Created automatically: tracker.db lives here
```

## Security notes

- Passwords are hashed (Werkzeug PBKDF2). Plain passwords are never stored.
- Use HTTPS when deployed (Render provides it). Keep `COOKIE_SECURE=1` there.
- This is a personal tool, not a multi-tenant service. Turn off open registration after you sign up.
