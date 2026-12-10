#!/usr/bin/env python3
"""
run.py — start Edge Watch with one command on Windows or Linux / Jetson
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  python run.py              set up (first time / after updates) and start backend + dashboard
  python run.py --backend    only the Flask backend   (port 5980)
  python run.py --frontend   only the dashboard        (port 8080)
  python run.py --setup      only install / update dependencies (and build the dashboard)
  python run.py --dev        dashboard from the Vite dev server (live reload, slow on a Jetson)

The dashboard is served from the production build (dist/), built once and again only when the
source changed: much lighter than the dev server, which made the Jetson lag.

Windows: use `py run.py` if `python` is not found.
Needs Python 3.11+ and Node.js 18+. Stop with Ctrl+C.
"""

import argparse
import hashlib
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
import shutil
import socket
import subprocess
import sys
import time

ROOT     = os.path.dirname(os.path.abspath(__file__))
BACKEND  = os.path.join(ROOT, "backend")
VENV     = os.path.join(BACKEND, "venv")
WINDOWS  = os.name == "nt"
VENV_PY  = os.path.join(VENV, "Scripts", "python.exe") if WINDOWS else os.path.join(VENV, "bin", "python")
REQS     = os.path.join(BACKEND, "requirements.txt")


def say(msg):
    print(f"[run] {msg}", flush=True)


def fail(msg):
    say(f"ERROR: {msg}")
    sys.exit(1)


def file_hash(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


# ─── Setup ────────────────────────────────────────────────────
def setup_backend():
    if sys.version_info < (3, 11):
        fail(f"Python 3.11 or newer is needed (this is {sys.version.split()[0]}).")
    if not os.path.isfile(VENV_PY):
        say("Creating Python environment backend/venv …")
        subprocess.run([sys.executable, "-m", "venv", VENV], check=True)

    # Re-install only when requirements.txt changed
    marker = os.path.join(VENV, ".requirements.sha256")
    wanted = file_hash(REQS)
    if not os.path.isfile(marker) or open(marker).read().strip() != wanted:
        say("Installing Python packages (first time can take several minutes on the Jetson) …")
        subprocess.run([VENV_PY, "-m", "pip", "install", "--upgrade", "pip"], check=True)
        subprocess.run([VENV_PY, "-m", "pip", "install", "-r", REQS], check=True)
        with open(marker, "w") as f:
            f.write(wanted)


def npm_cmd():
    npm = shutil.which("npm")       # finds npm.cmd on Windows
    if not npm:
        fail("Node.js / npm not found. Install Node.js 18 or newer: https://nodejs.org")
    return npm


def setup_frontend():
    npm    = npm_cmd()
    marker = os.path.join(ROOT, "node_modules", ".edgewatch-lock.sha256")
    wanted = file_hash(os.path.join(ROOT, "package-lock.json"))
    if not os.path.isfile(marker) or open(marker).read().strip() != wanted:
        say("Installing dashboard packages (npm install) …")
        subprocess.run([npm, "install", "--no-audit", "--no-fund"], cwd=ROOT, check=True)
        with open(marker, "w") as f:
            f.write(wanted)


DIST = os.path.join(ROOT, "dist")


def newest_mtime(*paths):
    newest = 0.0
    for p in paths:
        if os.path.isfile(p):
            newest = max(newest, os.path.getmtime(p))
        for d, dirs, files in os.walk(p):
            dirs[:] = [x for x in dirs if x not in ("node_modules", "venv", "__pycache__")]
            for f in files:
                newest = max(newest, os.path.getmtime(os.path.join(d, f)))
    return newest


def build_needed():
    index = os.path.join(DIST, "index.html")
    if not os.path.isfile(index):
        return True
    src = newest_mtime(*(os.path.join(ROOT, x) for x in ("src", "public", "index.html", "package-lock.json", "vite.config.ts")))
    return src > os.path.getmtime(index)


def build_frontend():
    """npm run build when dist/ is missing or older than the source (works offline).
    With a previous build there, nothing waits: it is served at once and the new build is made
    in the background (into dist.new, then swapped in), so the page is never down for a build."""
    if not build_needed():
        return
    if os.path.isfile(os.path.join(DIST, "index.html")):
        threading.Thread(target=_build_aside, daemon=True).start()
        return
    say("Building the dashboard (npm run build, a few minutes on a busy Jetson) …")
    p = subprocess.Popen([npm_cmd(), "run", "build"], cwd=ROOT)
    t0 = time.time()
    while p.poll() is None:            # a line every 30 s: the EdgeAI launcher sees it is busy, not hung
        try:
            p.wait(timeout=30)
        except subprocess.TimeoutExpired:
            say(f"… still building ({int(time.time() - t0)} s)")
    if p.returncode:
        raise subprocess.CalledProcessError(p.returncode, "npm run build")


def _build_aside():
    new, old = DIST + ".new", DIST + ".old"
    say("Source changed: serving the previous build while the new one is made …")
    try:
        subprocess.run([npm_cmd(), "run", "build", "--", "--outDir", new, "--emptyOutDir"],
                       cwd=ROOT, check=True, stdout=subprocess.DEVNULL)
        shutil.rmtree(old, ignore_errors=True)
        os.replace(DIST, old)
        os.replace(new, DIST)
        shutil.rmtree(old, ignore_errors=True)
        say("New build is live (reload the page to see it).")
    except (subprocess.CalledProcessError, OSError) as e:
        say(f"Background build failed ({e}) — keeping the previous build.")
        shutil.rmtree(new, ignore_errors=True)


def serve_dist(port, api_port):
    """Serve dist/ (any unknown path → index.html) and /runtime-config.js with the backend port.
    When the EdgeAI launcher runs the backend on its own (EDGE_BACKEND_PORT_FILE), the port is read
    from that file at every page load, so a restarted backend on another port is still found."""
    port_file = os.environ.get("EDGE_BACKEND_PORT_FILE")

    def config():
        port = api_port
        if port_file:
            try:
                with open(port_file) as f:
                    port = int(f.read().strip())
            except (OSError, ValueError):
                pass
        return f'window.EDGE_BACKEND_PORT = "{port}";\n'.encode()

    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *a, **kw):
            super().__init__(*a, directory=DIST, **kw)

        def log_message(self, *a):
            pass

        def end_headers(self):
            if self.path.startswith("/assets/"):     # file names carry a hash
                self.send_header("Cache-Control", "public, max-age=31536000, immutable")
            else:
                self.send_header("Cache-Control", "no-cache")
            super().end_headers()

        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if path == "/runtime-config.js":
                body = config()
                self.send_response(200)
                self.send_header("Content-Type", "application/javascript")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if not os.path.exists(self.translate_path(path)) or path == "/":
                self.path = "/index.html"
            super().do_GET()

    ThreadingHTTPServer.allow_reuse_address = True
    srv = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


class ServerProc:
    """Makes the in-process dist server look like a Popen for start()'s loop."""
    returncode = None

    def __init__(self, srv):
        self.srv = srv

    def poll(self):
        return None

    def terminate(self):
        self.srv.shutdown()

    def wait(self, timeout=None):
        return 0

    kill = terminate


# ─── Start ────────────────────────────────────────────────────
def lan_ip():
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))   # no packet is sent
            return s.getsockname()[0]
    except OSError:
        return None


def port_free(port):
    for addr in ("0.0.0.0", "127.0.0.1"):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            # Windows: SO_REUSEADDR would bind over a port that is in use, so bind exclusively there
            s.setsockopt(socket.SOL_SOCKET, getattr(socket, "SO_EXCLUSIVEADDRUSE", socket.SO_REUSEADDR) if os.name == "nt" else socket.SO_REUSEADDR, 1)
            try:
                s.bind((addr, port))
            except OSError:
                return False
    return True


def pick_port(preferred, avoid=(), what="port"):
    """Adaptive port: the preferred port, or the next free one when another program holds it."""
    for port in range(preferred, preferred + 50):
        if port not in avoid and port_free(port):
            if port != preferred:
                say(f"{what} {preferred} is taken by another program — using {port} instead.")
            return port
    fail(f"no free {what} in {preferred}-{preferred + 49}")


def start(backend, frontend, dev=False):
    procs = []
    # Ports: PORT (dashboard, default 8080) and EDGE_BACKEND_PORT (backend, default 5980) are the
    # preferred ones; both move to the next free port if another program has them.
    web_port = pick_port(int(os.environ.get("PORT") or 8080), what="Dashboard port") if frontend else None
    api_port = int(os.environ.get("EDGE_BACKEND_PORT") or 5980)
    if backend:
        api_port = pick_port(api_port, avoid={web_port}, what="Backend port")
    env = dict(os.environ, EDGE_BACKEND_PORT=str(api_port), VITE_BACKEND_PORT=str(api_port))
    if backend:
        if not os.path.isfile(os.path.join(BACKEND, ".env")):
            say("Note: backend/.env not found — using defaults. Copy backend/.env.example to backend/.env to configure.")
        procs.append(("backend", subprocess.Popen([VENV_PY, "app.py"], cwd=BACKEND, env=env)))
    if frontend and dev:
        procs.append(("dashboard", subprocess.Popen(
            [npm_cmd(), "run", "dev", "--", "--port", str(web_port), "--strictPort"], cwd=ROOT, env=env)))
    elif frontend:
        procs.append(("dashboard", ServerProc(serve_dist(web_port, api_port))))
    if os.environ.get("EDGEAI_PORT_FILE"):          # tells the EdgeAI launcher which port it got
        with open(os.environ["EDGEAI_PORT_FILE"], "w") as f:
            f.write(str(web_port if frontend else api_port))

    time.sleep(3)
    ip = lan_ip()
    if frontend:
        say(f"Dashboard:  http://localhost:{web_port}" + (f"   (other PCs: http://{ip}:{web_port})" if ip else ""))
    if backend:
        say(f"Backend:    http://localhost:{api_port}/api/health-check")
    say("Press Ctrl+C to stop.")

    try:
        while all(p.poll() is None for _, p in procs):
            time.sleep(1)
        for name, p in procs:
            if p.poll() is not None:
                say(f"{name} stopped (exit code {p.returncode}) — stopping the rest.")
    except KeyboardInterrupt:
        say("Stopping …")
    finally:
        for _, p in procs:
            if p.poll() is None:
                p.terminate()
        for _, p in procs:
            try:
                p.wait(timeout=10)
            except subprocess.TimeoutExpired:
                p.kill()


def main():
    ap = argparse.ArgumentParser(description="Start Edge Watch (Windows / Linux / Jetson)")
    ap.add_argument("--backend", action="store_true", help="only start the backend")
    ap.add_argument("--frontend", action="store_true", help="only start the dashboard")
    ap.add_argument("--setup", action="store_true", help="only install / update dependencies")
    ap.add_argument("--dev", action="store_true", help="dashboard from the Vite dev server instead of the build")
    args = ap.parse_args()

    both     = not (args.backend or args.frontend)
    backend  = args.backend or both
    frontend = args.frontend or both

    # With no internet, a failed install must not stop an app that is already
    # installed: report it and start with what is there.
    def guarded(step, installed):
        try:
            step()
        except (subprocess.CalledProcessError, OSError) as e:
            if args.setup or not installed:
                raise
            say(f"Could not update packages ({e}) — no internet? Starting with the installed ones.")

    if backend:
        guarded(setup_backend, os.path.isfile(VENV_PY))
    if frontend:
        guarded(setup_frontend, os.path.isdir(os.path.join(ROOT, "node_modules")))
    dev = args.dev
    if frontend and not dev:
        try:
            build_frontend()
        except (subprocess.CalledProcessError, OSError) as e:
            if args.setup:
                raise
            if os.path.isfile(os.path.join(DIST, "index.html")):
                say(f"Build failed ({e}) — serving the previous build.")
            else:
                say(f"Build failed ({e}) — using the dev server instead.")
                dev = True
    if not args.setup:
        start(backend, frontend, dev)


if __name__ == "__main__":
    main()
