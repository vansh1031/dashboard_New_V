#!/usr/bin/env python3
"""
EdgeAI launcher: the one service that runs on the device.

* Serves the dashboard (dashboard/) and the static apps (OEE Agent, Wheel Assembly).
* Starts each application the first time its card is opened, and keeps it running
  so switching back to it is instant. Crashed apps are restarted on the next open.
* GET  /api/apps               -> card list + live status of every app
* POST /api/apps/<key>/start   -> start the app if it is not already answering
* POST /api/apps/<key>/stop    -> stop an app the launcher started

Only the Python standard library is used, so nothing has to be installed.
Run:  python3 launcher/launcher.py        (normally via ./start.sh or the systemd service)
"""

import json
import mimetypes
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG_FILE = os.path.join(ROOT, "apps.json")
DASHBOARD_DIR = os.path.join(ROOT, "dashboard")
LOG_DIR = os.path.join(ROOT, "logs")
PROBE_TIMEOUT = 1.5

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("font/woff2", ".woff2")


def log(msg):
    print(f"[launcher] {time.strftime('%H:%M:%S')} {msg}", flush=True)


def load_config():
    with open(CONFIG_FILE, encoding="utf-8") as f:
        cfg = json.load(f)
    by_key = {}
    for app in cfg["apps"]:
        if app.get("static"):
            app["url"] = f"/apps/{app['key']}/"
        by_key[app["key"]] = app
    return cfg, by_key


def tool_paths():
    """Interpreters used for {python} / {npm}; override with EDGEAI_PYTHON / EDGEAI_NODE_BIN."""
    python = os.environ.get("EDGEAI_PYTHON") or sys.executable
    node_bin = os.environ.get("EDGEAI_NODE_BIN", "")
    npm = os.path.join(node_bin, "npm") if node_bin else (shutil.which("npm") or "npm")
    return {"{python}": python, "{npm}": npm}


def probe(url):
    """True when something answers HTTP at url (any status code counts as 'up')."""
    try:
        with urllib.request.urlopen(url, timeout=PROBE_TIMEOUT):
            return True
    except urllib.error.HTTPError:
        return True
    except Exception:
        return False


class AppManager:
    def __init__(self, apps):
        self.apps = apps
        self.procs = {}          # key -> Popen
        self.started_at = {}     # key -> time the launcher started it
        self.lock = threading.Lock()
        os.makedirs(LOG_DIR, exist_ok=True)

    def _expand(self, args):
        tools = tool_paths()
        return [tools.get(a, a) for a in args]

    def _env(self, app):
        env = dict(os.environ)
        node_bin = os.environ.get("EDGEAI_NODE_BIN")
        if node_bin:
            env["PATH"] = node_bin + os.pathsep + env.get("PATH", "")
        env.update(app.get("env", {}))
        return env

    def status(self, key):
        app = self.apps[key]
        if app.get("static"):
            return "online"
        if probe(app.get("probe") or app["url"]):
            return "online"
        if app.get("external"):
            return "offline"
        p = self.procs.get(key)
        if p and p.poll() is None:
            return "starting"
        if p and p.poll() is not None:
            return "crashed"
        return "stopped"

    def start(self, key):
        app = self.apps[key]
        if app.get("static") or app.get("external"):
            return self.status(key)
        with self.lock:
            p = self.procs.get(key)
            if p and p.poll() is None:
                return "starting" if not probe(app.get("probe") or app["url"]) else "online"
            if probe(app.get("probe") or app["url"]):
                return "online"                       # already running (e.g. its own service)
            cwd = os.path.join(ROOT, app["cwd"])
            logf = open(os.path.join(LOG_DIR, f"{key}.log"), "ab")
            env = self._env(app)
            marker = app.get("setup_marker")
            cmd = self._expand(app["cmd"])
            if app.get("setup") and marker and not os.path.exists(os.path.join(cwd, marker)):
                # first run: install dependencies, then start (one shell so it runs in order)
                setup = " ".join(_q(a) for a in self._expand(app["setup"]))
                cmd = ["/bin/sh", "-c", f"{setup} && exec {' '.join(_q(a) for a in cmd)}"]
            log(f"starting {key}: {' '.join(cmd)} (in {cwd})")
            kwargs = {"start_new_session": True} if os.name != "nt" else {
                "creationflags": subprocess.CREATE_NEW_PROCESS_GROUP}
            self.procs[key] = subprocess.Popen(cmd, cwd=cwd, env=env, stdout=logf,
                                               stderr=subprocess.STDOUT, **kwargs)
            self.started_at[key] = time.time()
            return "starting"

    def stop(self, key):
        with self.lock:
            p = self.procs.pop(key, None)
        if not p or p.poll() is not None:
            return
        log(f"stopping {key}")
        try:
            if os.name != "nt":
                os.killpg(p.pid, signal.SIGTERM)
            else:
                p.terminate()
            p.wait(timeout=10)
        except Exception:
            try:
                if os.name != "nt":
                    os.killpg(p.pid, signal.SIGKILL)
                else:
                    p.kill()
            except Exception:
                pass

    def stop_all(self):
        for key in list(self.procs):
            self.stop(key)


def _q(s):
    return "'" + str(s).replace("'", "'\\''") + "'"


CFG, APPS = load_config()
MANAGER = AppManager(APPS)


def public_app(app, status):
    keys = ("key", "name", "desc", "tech", "url", "external")
    out = {k: app[k] for k in keys if k in app}
    out["status"] = status
    out["managed"] = bool(app.get("cmd"))
    return out


class Handler(SimpleHTTPRequestHandler):
    server_version = "EdgeAILauncher/1.0"

    def log_message(self, fmt, *args):     # keep the journal quiet
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/apps":
            keys = list(APPS)
            results = {}
            threads = [threading.Thread(target=lambda k=k: results.__setitem__(k, MANAGER.status(k)))
                       for k in keys]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
            return self._json({"apps": [public_app(APPS[k], results[k]) for k in keys]})
        if path.startswith("/api/apps/") and path.endswith("/status"):
            key = path.split("/")[3]
            if key not in APPS:
                return self._json({"error": "unknown app"}, 404)
            return self._json({"key": key, "status": MANAGER.status(key)})
        if path == "/api/health":
            return self._json({"ok": True})
        return self._static(path)

    def do_POST(self):
        parts = urlparse(self.path).path.strip("/").split("/")
        # api/apps/<key>/<action>
        if len(parts) == 4 and parts[:2] == ["api", "apps"] and parts[2] in APPS:
            key, action = parts[2], parts[3]
            if action == "start":
                return self._json({"key": key, "status": MANAGER.start(key)})
            if action == "stop":
                MANAGER.stop(key)
                return self._json({"key": key, "status": MANAGER.status(key)})
        return self._json({"error": "not found"}, 404)

    def _static(self, path):
        path = unquote(path)
        if path in ("", "/"):
            path = "/index.html"
        if path.startswith("/apps/"):
            # /apps/<key>/<file>  ->  the static app's folder
            rest = path[len("/apps/"):]
            key, _, sub = rest.partition("/")
            app = APPS.get(key)
            if not app or not app.get("static"):
                return self.send_error(404)
            base = os.path.join(ROOT, app["static"])
            sub = sub or "index.html"
        else:
            base, sub = DASHBOARD_DIR, path.lstrip("/")
        full = os.path.realpath(os.path.join(base, sub))
        if not full.startswith(os.path.realpath(base) + os.sep):
            return self.send_error(403)
        if os.path.isdir(full):
            full = os.path.join(full, "index.html")
        if not os.path.isfile(full):
            return self.send_error(404)
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        with open(full, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)


def main():
    host = os.environ.get("EDGEAI_HOST", "127.0.0.1")
    port = int(os.environ.get("EDGEAI_PORT", CFG.get("dashboard_port", 8090)))
    server = ThreadingHTTPServer((host, port), Handler)
    server.daemon_threads = True

    def shutdown(*_):
        log("shutting down, stopping apps …")
        MANAGER.stop_all()
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)

    # Optional: start some apps at boot so their first open is instant (EDGEAI_PRELOAD=digital_twin,edge_ai)
    for key in filter(None, os.environ.get("EDGEAI_PRELOAD", "").split(",")):
        if key in APPS:
            MANAGER.start(key)

    log(f"dashboard on http://{host}:{port}/")
    server.serve_forever()
    MANAGER.stop_all()


if __name__ == "__main__":
    main()
