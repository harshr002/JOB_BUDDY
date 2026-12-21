"""Job Search Tracker: Flask backend with per-user accounts and SQLite storage.

Run locally:   python app.py          (then open http://127.0.0.1:5000)
Run in prod:   gunicorn app:app       (see render.yaml)
"""
import csv
import io
import os
import re
import sqlite3
from datetime import date, datetime, timedelta
from functools import wraps

from flask import Flask, Response, g, jsonify, request, send_from_directory, session
from werkzeug.security import check_password_hash, generate_password_hash

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.environ.get("DATA_DIR", os.path.join(BASE_DIR, "data"))
DB_PATH = os.path.join(DATA_DIR, "tracker.db")
ALLOW_REGISTRATION = os.environ.get("ALLOW_REGISTRATION", "1") == "1"

APP_STATUSES = ["Applied", "Screening", "Interview", "Offer", "Rejected", "Ghosted", "Withdrawn"]
NO_RESPONSE = ("Applied", "Ghosted", "Withdrawn")  # statuses that mean "no reply yet / not counted as a reply"
MOCK_STATUSES = ["Scheduled", "Done", "Cancelled"]
APP_FIELDS = ["company", "role", "location", "source", "job_url", "salary",
              "applied_on", "status", "responded_on", "next_step_on", "notes"]
MOCK_FIELDS = ["scheduled_at", "kind", "company", "interviewer", "status", "score", "feedback", "notes"]

app = Flask(__name__, static_folder=os.path.join(BASE_DIR, "static"), static_url_path="")
app.secret_key = os.environ.get("SECRET_KEY") or os.urandom(32)  # set SECRET_KEY in production
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.environ.get("COOKIE_SECURE", "0") == "1",
    PERMANENT_SESSION_LIFETIME=timedelta(days=30),
)

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    company TEXT NOT NULL,
    role TEXT NOT NULL,
    location TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    job_url TEXT NOT NULL DEFAULT '',
    salary TEXT NOT NULL DEFAULT '',
    applied_on TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'Applied',
    responded_on TEXT,
    next_step_on TEXT,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS study_topics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    target_hours REAL NOT NULL DEFAULT 0,
    UNIQUE (user_id, name)
);
CREATE TABLE IF NOT EXISTS study_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    topic_id INTEGER REFERENCES study_topics(id) ON DELETE SET NULL,
    studied_on TEXT NOT NULL,
    minutes INTEGER NOT NULL,
    notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS mock_interviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scheduled_at TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'Technical',
    company TEXT NOT NULL DEFAULT '',
    interviewer TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'Scheduled',
    score INTEGER,
    feedback TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    study_goal_hours REAL NOT NULL DEFAULT 100,
    applications_goal INTEGER NOT NULL DEFAULT 50
);
"""


# ---------- database helpers ----------

def db():
    if "db" not in g:
        g.db = sqlite3.connect(DB_PATH)
        g.db.row_factory = sqlite3.Row
        g.db.execute("PRAGMA foreign_keys = ON")
    return g.db


@app.teardown_appcontext
def _close_db(_exc):
    conn = g.pop("db", None)
    if conn is not None:
        conn.close()


def init_db():
    os.makedirs(DATA_DIR, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.executescript(SCHEMA)
    conn.commit()
    conn.close()


init_db()


def me():
    return session["user_id"]


def owns(table, row_id):
    row = db().execute(f"SELECT 1 FROM {table} WHERE id=? AND user_id=?", (row_id, me())).fetchone()
    return row is not None


def get_one(table, row_id):
    row = db().execute(f"SELECT * FROM {table} WHERE id=? AND user_id=?", (row_id, me())).fetchone()
    return dict(row) if row else None


def insert(table, values):
    # Column names come only from the whitelists in clean_* functions, never from user input.
    values = {**values, "user_id": me()}
    cols = ", ".join(values)
    marks = ", ".join("?" for _ in values)
    cur = db().execute(f"INSERT INTO {table} ({cols}) VALUES ({marks})", tuple(values.values()))
    db().commit()
    return cur.lastrowid


def update(table, row_id, values):
    if not values:
        return
    sets = ", ".join(f"{k}=?" for k in values)
    db().execute(f"UPDATE {table} SET {sets} WHERE id=? AND user_id=?",
                 (*values.values(), row_id, me()))
    db().commit()


def delete_row(table, row_id):
    if not owns(table, row_id):
        return err("Not found.", 404)
    db().execute(f"DELETE FROM {table} WHERE id=? AND user_id=?", (row_id, me()))
    db().commit()
    return jsonify(ok=True)


def load_settings(uid):
    db().execute("INSERT OR IGNORE INTO settings (user_id) VALUES (?)", (uid,))
    db().commit()
    row = db().execute("SELECT study_goal_hours, applications_goal FROM settings WHERE user_id=?", (uid,)).fetchone()
    return dict(row)


# ---------- generic helpers ----------

def err(message, code=400):
    return jsonify(error=message), code


def read_json():
    return request.get_json(silent=True) or {}


def text(value, limit=500):
    return "" if value is None else str(value).strip()[:limit]


def valid_date(value):
    try:
        date.fromisoformat(str(value))
        return True
    except (TypeError, ValueError):
        return False


def valid_datetime(value):
    try:
        datetime.strptime(str(value), "%Y-%m-%dT%H:%M")
        return True
    except (TypeError, ValueError):
        return False


def parse_day(value):
    try:
        return date.fromisoformat(str(value)[:10])
    except (TypeError, ValueError):
        return None


def pct(done, target):
    return min(100, round(done / target * 100)) if target and target > 0 else 0


def login_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if "user_id" not in session:
            return err("Please log in.", 401)
        return fn(*args, **kwargs)
    return wrapper


# ---------- validation ----------

def clean_application(data):
    out = {}
    for f in APP_FIELDS:
        if f in data:
            out[f] = text(data[f], 2000 if f == "notes" else 300)
    if out.get("status") and out["status"] not in APP_STATUSES:
        raise ValueError("Unknown status.")
    for f in ("applied_on", "responded_on", "next_step_on"):
        if out.get(f) and not valid_date(out[f]):
            raise ValueError(f"{f.replace('_', ' ').capitalize()} must be a date.")
    for f in ("company", "role", "applied_on", "status"):
        if f in out and not out[f]:
            raise ValueError(f"{f.replace('_', ' ').capitalize()} can't be empty.")
    if out.get("job_url") and not out["job_url"].lower().startswith(("http://", "https://")):
        raise ValueError("Job link must start with http:// or https://")
    return out


def clean_mock(data, creating=False):
    out = {}
    for f in MOCK_FIELDS:
        if f in data:
            out[f] = text(data[f], 2000 if f in ("feedback", "notes") else 200)
    if "scheduled_at" in out and not valid_datetime(out["scheduled_at"]):
        raise ValueError("Pick a valid date and time.")
    if "status" in out and out["status"] not in MOCK_STATUSES:
        raise ValueError("Unknown mock status.")
    if "score" in out:
        if out["score"] == "":
            out["score"] = None
        else:
            try:
                out["score"] = int(out["score"])
            except ValueError:
                raise ValueError("Score must be a whole number from 1 to 10.")
            if not 1 <= out["score"] <= 10:
                raise ValueError("Score must be from 1 to 10.")
    if creating:
        if not valid_datetime(out.get("scheduled_at")):
            raise ValueError("Pick a valid date and time.")
        out["kind"] = out.get("kind") or "Technical"
        out["status"] = out.get("status") or "Scheduled"
    return out


def clean_topic(data):
    out = {}
    if "name" in data:
        out["name"] = text(data["name"], 120)
        if not out["name"]:
            raise ValueError("Topic name is required.")
    if "target_hours" in data:
        try:
            hours = float(data["target_hours"] or 0)
        except (TypeError, ValueError):
            raise ValueError("Target hours must be a number.")
        if not 0 <= hours <= 10000:
            raise ValueError("Target hours must be between 0 and 10000.")
        out["target_hours"] = hours
    return out


def clean_session(data, creating=False):
    out = {}
    if "topic_id" in data:
        raw = data["topic_id"]
        if raw in (None, ""):
            out["topic_id"] = None
        else:
            try:
                tid = int(raw)
            except (TypeError, ValueError):
                raise ValueError("Pick a valid topic.")
            if not owns("study_topics", tid):
                raise ValueError("Topic not found.")
            out["topic_id"] = tid
    if "studied_on" in data:
        if not valid_date(data["studied_on"]):
            raise ValueError("Date must be YYYY-MM-DD.")
        out["studied_on"] = data["studied_on"]
    if "minutes" in data:
        try:
            minutes = int(data["minutes"])
        except (TypeError, ValueError):
            raise ValueError("Minutes must be a whole number.")
        if not 1 <= minutes <= 1440:
            raise ValueError("Minutes must be between 1 and 1440.")
        out["minutes"] = minutes
    if "notes" in data:
        out["notes"] = text(data["notes"], 1000)
    if creating and ("studied_on" not in out or "minutes" not in out):
        raise ValueError("Date and minutes are required.")
    return out


# ---------- auth ----------

USERNAME_RE = re.compile(r"[a-z0-9_.-]{3,32}")


@app.post("/api/register")
def register():
    if not ALLOW_REGISTRATION:
        return err("Registration is closed.", 403)
    data = read_json()
    username = text(data.get("username"), 32).lower()
    password = data.get("password") or ""
    if not USERNAME_RE.fullmatch(username):
        return err("Username: 3-32 characters, letters, numbers, . _ - only.")
    if len(password) < 8:
        return err("Password needs at least 8 characters.")
    try:
        cur = db().execute("INSERT INTO users (username, password_hash) VALUES (?, ?)",
                           (username, generate_password_hash(password)))
        db().commit()
    except sqlite3.IntegrityError:
        return err("That username is taken.", 409)
    session.clear()
    session.permanent = True
    session["user_id"] = cur.lastrowid
    session["username"] = username
    return jsonify(username=username), 201


@app.post("/api/login")
def login():
    data = read_json()
    username = text(data.get("username"), 32).lower()
    password = data.get("password") or ""
    row = db().execute("SELECT id, password_hash FROM users WHERE username=?", (username,)).fetchone()
    if not row or not check_password_hash(row["password_hash"], password):
        return err("Wrong username or password.", 401)
    session.clear()
    session.permanent = True
    session["user_id"] = row["id"]
    session["username"] = username
    return jsonify(username=username)


@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify(ok=True)


@app.get("/api/me")
@login_required
def who_am_i():
    return jsonify(username=session.get("username"))


@app.post("/api/password")
@login_required
def change_password():
    data = read_json()
    row = db().execute("SELECT password_hash FROM users WHERE id=?", (me(),)).fetchone()
    if not check_password_hash(row["password_hash"], data.get("current_password") or ""):
        return err("Current password is wrong.", 403)
    new_password = data.get("new_password") or ""
    if len(new_password) < 8:
        return err("New password needs at least 8 characters.")
    db().execute("UPDATE users SET password_hash=? WHERE id=?", (generate_password_hash(new_password), me()))
    db().commit()
    return jsonify(ok=True)


# ---------- applications ----------

@app.get("/api/applications")
@login_required
def list_applications():
    rows = db().execute(
        "SELECT * FROM applications WHERE user_id=? ORDER BY applied_on DESC, id DESC", (me(),)).fetchall()
    return jsonify([dict(r) for r in rows])


@app.post("/api/applications")
@login_required
def create_application():
    try:
        v = clean_application(read_json())
        if not v.get("company") or not v.get("role"):
            raise ValueError("Company and role are required.")
    except ValueError as e:
        return err(str(e))
    v["applied_on"] = v.get("applied_on") or date.today().isoformat()
    v["status"] = v.get("status") or "Applied"
    if v["status"] not in NO_RESPONSE and not v.get("responded_on"):
        v["responded_on"] = date.today().isoformat()
    new_id = insert("applications", v)
    return jsonify(get_one("applications", new_id)), 201


@app.put("/api/applications/<int:row_id>")
@login_required
def update_application(row_id):
    if not owns("applications", row_id):
        return err("Not found.", 404)
    try:
        v = clean_application(read_json())
    except ValueError as e:
        return err(str(e))
    if v.get("status") and v["status"] not in NO_RESPONSE and not v.get("responded_on"):
        current = get_one("applications", row_id)
        if not current["responded_on"]:
            v["responded_on"] = date.today().isoformat()
    update("applications", row_id, v)
    return jsonify(get_one("applications", row_id))


@app.delete("/api/applications/<int:row_id>")
@login_required
def delete_application(row_id):
    return delete_row("applications", row_id)


# ---------- study topics & sessions ----------

@app.get("/api/topics")
@login_required
def list_topics():
    rows = db().execute("SELECT * FROM study_topics WHERE user_id=? ORDER BY name", (me(),)).fetchall()
    return jsonify([dict(r) for r in rows])


@app.post("/api/topics")
@login_required
def create_topic():
    try:
        v = clean_topic(read_json())
        if not v.get("name"):
            raise ValueError("Topic name is required.")
        v.setdefault("target_hours", 0.0)
        new_id = insert("study_topics", v)
    except sqlite3.IntegrityError:
        return err("You already have a topic with that name.", 409)
    except ValueError as e:
        return err(str(e))
    return jsonify(get_one("study_topics", new_id)), 201


@app.put("/api/topics/<int:row_id>")
@login_required
def update_topic(row_id):
    if not owns("study_topics", row_id):
        return err("Not found.", 404)
    try:
        v = clean_topic(read_json())
        update("study_topics", row_id, v)
    except sqlite3.IntegrityError:
        return err("You already have a topic with that name.", 409)
    except ValueError as e:
        return err(str(e))
    return jsonify(get_one("study_topics", row_id))


@app.delete("/api/topics/<int:row_id>")
@login_required
def delete_topic(row_id):
    return delete_row("study_topics", row_id)


@app.get("/api/study-sessions")
@login_required
def list_sessions():
    rows = db().execute(
        "SELECT * FROM study_sessions WHERE user_id=? ORDER BY studied_on DESC, id DESC", (me(),)).fetchall()
    return jsonify([dict(r) for r in rows])


@app.post("/api/study-sessions")
@login_required
def create_session():
    try:
        v = clean_session(read_json(), creating=True)
    except ValueError as e:
        return err(str(e))
    v.setdefault("topic_id", None)
    v.setdefault("notes", "")
    new_id = insert("study_sessions", v)
    return jsonify(get_one("study_sessions", new_id)), 201


@app.delete("/api/study-sessions/<int:row_id>")
@login_required
def delete_session(row_id):
    return delete_row("study_sessions", row_id)


# ---------- mock interviews ----------

@app.get("/api/mocks")
@login_required
def list_mocks():
    rows = db().execute(
        "SELECT * FROM mock_interviews WHERE user_id=? ORDER BY scheduled_at DESC, id DESC", (me(),)).fetchall()
    return jsonify([dict(r) for r in rows])


@app.post("/api/mocks")
@login_required
def create_mock():
    try:
        v = clean_mock(read_json(), creating=True)
    except ValueError as e:
        return err(str(e))
    new_id = insert("mock_interviews", v)
    return jsonify(get_one("mock_interviews", new_id)), 201


@app.put("/api/mocks/<int:row_id>")
@login_required
def update_mock(row_id):
    if not owns("mock_interviews", row_id):
        return err("Not found.", 404)
    try:
        v = clean_mock(read_json())
    except ValueError as e:
        return err(str(e))
    update("mock_interviews", row_id, v)
    return jsonify(get_one("mock_interviews", row_id))


@app.delete("/api/mocks/<int:row_id>")
@login_required
def delete_mock(row_id):
    return delete_row("mock_interviews", row_id)


# ---------- settings ----------

@app.get("/api/settings")
@login_required
def get_settings():
    return jsonify(load_settings(me()))


@app.put("/api/settings")
@login_required
def save_settings():
    data = read_json()
    try:
        goal_hours = float(data.get("study_goal_hours"))
        apps_goal = int(data.get("applications_goal"))
    except (TypeError, ValueError):
        return err("Goals must be numbers.")
    if not (0 <= goal_hours <= 10000 and 0 <= apps_goal <= 10000):
        return err("Goals must be between 0 and 10000.")
    load_settings(me())
    db().execute("UPDATE settings SET study_goal_hours=?, applications_goal=? WHERE user_id=?",
                 (goal_hours, apps_goal, me()))
    db().commit()
    return jsonify(load_settings(me()))


# ---------- dashboard stats ----------

@app.get("/api/stats")
@login_required
def stats():
    uid = me()
    # The browser sends its own local date and time so "today" and "upcoming" match the user's clock.
    today = parse_day(request.args.get("today")) or date.today()
    now_str = request.args.get("now", "")[:16]
    if not valid_datetime(now_str):
        now_str = datetime.now().strftime("%Y-%m-%dT%H:%M")
    goals = load_settings(uid)

    # Applications
    apps = [dict(r) for r in db().execute("SELECT * FROM applications WHERE user_id=?", (uid,))]
    applied = len(apps)
    responded_apps = [a for a in apps if a["status"] not in NO_RESPONSE]
    responded = len(responded_apps)
    interviews = sum(a["status"] in ("Interview", "Offer") for a in apps)
    offers = sum(a["status"] == "Offer" for a in apps)
    rejected = sum(a["status"] == "Rejected" for a in apps)
    status_counts = {s: 0 for s in APP_STATUSES}
    for a in apps:
        status_counts[a["status"]] = status_counts.get(a["status"], 0) + 1
    gaps = []
    for a in responded_apps:
        applied_day, replied_day = parse_day(a["applied_on"]), parse_day(a["responded_on"])
        if applied_day and replied_day and replied_day >= applied_day:
            gaps.append((replied_day - applied_day).days)
    monday = today - timedelta(days=today.weekday())
    week_counts = {(monday - timedelta(weeks=i)).isoformat(): 0 for i in range(11, -1, -1)}
    for a in apps:
        d = parse_day(a["applied_on"])
        if d:
            key = (d - timedelta(days=d.weekday())).isoformat()
            if key in week_counts:
                week_counts[key] += 1

    # Study
    topics = [dict(r) for r in db().execute("SELECT * FROM study_topics WHERE user_id=? ORDER BY name", (uid,))]
    sess = [dict(r) for r in db().execute(
        "SELECT topic_id, studied_on, minutes FROM study_sessions WHERE user_id=?", (uid,))]
    per_topic, per_day = {}, {}
    for s in sess:
        if s["topic_id"] is not None:
            per_topic[s["topic_id"]] = per_topic.get(s["topic_id"], 0) + s["minutes"]
        per_day[s["studied_on"]] = per_day.get(s["studied_on"], 0) + s["minutes"]
    done_hours = sum(s["minutes"] for s in sess) / 60
    goal_hours = goals["study_goal_hours"]
    topic_rows = []
    for t in topics:
        done_t = per_topic.get(t["id"], 0) / 60
        topic_rows.append({
            "id": t["id"], "name": t["name"], "target_hours": t["target_hours"],
            "done_hours": round(done_t, 2),
            "left_hours": round(max(t["target_hours"] - done_t, 0), 2),
            "percent": pct(done_t, t["target_hours"]),
        })
    daily = []
    for i in range(13, -1, -1):
        d = (today - timedelta(days=i)).isoformat()
        daily.append({"date": d, "hours": round(per_day.get(d, 0) / 60, 2)})
    week_minutes = sum(per_day.get((today - timedelta(days=i)).isoformat(), 0) for i in range(7))
    today_minutes = per_day.get(today.isoformat(), 0)
    streak = 0
    cursor = today if per_day.get(today.isoformat()) else today - timedelta(days=1)
    while per_day.get(cursor.isoformat()):
        streak += 1
        cursor -= timedelta(days=1)

    # Mock interviews
    mocks = [dict(r) for r in db().execute("SELECT * FROM mock_interviews WHERE user_id=?", (uid,))]
    done_mocks = [m for m in mocks if m["status"] == "Done"]
    scheduled = [m for m in mocks if m["status"] == "Scheduled"]
    upcoming = sorted((m for m in scheduled if m["scheduled_at"] >= now_str), key=lambda m: m["scheduled_at"])
    overdue = sum(1 for m in scheduled if m["scheduled_at"] < now_str)
    scored = sorted((m for m in done_mocks if m["score"] is not None), key=lambda m: m["scheduled_at"])
    avg_score = round(sum(m["score"] for m in scored) / len(scored), 1) if scored else None

    return jsonify({
        "applied": applied,
        "responded": responded,
        "response_rate": round(responded / applied * 100) if applied else 0,
        "interviews": interviews,
        "offers": offers,
        "rejected": rejected,
        "avg_response_days": round(sum(gaps) / len(gaps), 1) if gaps else None,
        "status_counts": status_counts,
        "weekly_applications": [{"week": k, "count": v} for k, v in week_counts.items()],
        "applications_goal": goals["applications_goal"],
        "applications_goal_percent": pct(applied, goals["applications_goal"]),
        "study": {
            "goal_hours": goal_hours,
            "done_hours": round(done_hours, 2),
            "left_hours": round(max(goal_hours - done_hours, 0), 2),
            "percent": pct(done_hours, goal_hours),
            "today_minutes": today_minutes,
            "week_minutes": week_minutes,
            "streak_days": streak,
            "daily": daily,
            "topics": topic_rows,
        },
        "mocks": {
            "done": len(done_mocks),
            "scheduled": len(scheduled),
            "overdue": overdue,
            "avg_score": avg_score,
            "next": upcoming[0] if upcoming else None,
            "upcoming": upcoming[:10],
            "score_trend": [{"date": m["scheduled_at"][:10], "score": m["score"], "kind": m["kind"]}
                            for m in scored[-20:]],
        },
    })


# ---------- export ----------

@app.get("/api/export/applications.csv")
@login_required
def export_applications():
    cols = ["company", "role", "location", "source", "job_url", "salary",
            "applied_on", "status", "responded_on", "next_step_on", "notes"]
    rows = db().execute(
        f"SELECT {', '.join(cols)} FROM applications WHERE user_id=? ORDER BY applied_on, id", (me(),)).fetchall()
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(cols)
    for r in rows:
        writer.writerow([r[c] or "" for c in cols])
    return Response(buf.getvalue(), mimetype="text/csv",
                    headers={"Content-Disposition": "attachment; filename=applications.csv"})


# ---------- pages ----------

@app.get("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.get("/healthz")
def healthz():
    return "ok"


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5000"))
    print(f"Job Search Tracker running at http://127.0.0.1:{port}")
    app.run(host="127.0.0.1", port=port, debug=False)
