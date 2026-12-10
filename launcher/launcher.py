#!/usr/bin/env python3
"""
EdgeAI launcher: the one service that runs on the device.

* Serves the dashboard (dashboard/) and the static app (OEE Agent).
* Starts each application the first time its card is opened, and keeps it running
  so switching back to it is instant. Crashed apps are restarted on the next open.
* GET  /api/apps               -> card list + live status of every app
* POST /api/apps/<key>/start   -> start the app if it is not already answering
* POST /api/apps/<key>/stop    -> stop an app the launcher started
* Adaptive ports: an app's port in apps.json is only its preferred port. If another program
  holds it, the launcher picks the next free port and hands it to the app (the app's
  'port_env' variable). The app writes the port it really got to logs/<key>.port, and the
  dashboard always opens the app on that port. The dashboard itself does the same
  (EDGEAI_PORT preferred, actual port in logs/dashboard.port for the kiosk browser).

* Self-repair: with EDGEAI_PRELOAD="all" every app starts at boot and a watchdog keeps them
  running. When an app crashes or never answers, its log is read, the cause is recognised
  (missing libraries, broken Node packages, Arduino not usable, port busy, full disk …), the fix
  is applied OFFLINE with deploy/repair.sh (from the deps/ copy made by setup-apps.sh) and
  the app is started again. Every step is written to logs/repair.log.
* Offline: apps are started with pip / npm / Hugging Face set to offline, so nothing they do
  reaches out to the internet.

Only the Python standard library is used, so nothing has to be installed.
Run:  python3 launcher/launcher.py        (normally via ./start.sh or the systemd service)
"""

import json
import mimetypes
import os
import shutil
import signal
import socket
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
PORT_TRIES = 50            # look this many ports above the preferred one
DEPS_DIR = os.path.join(ROOT, "deps")
START_GRACE = 240          # seconds an app may take to answer after a start before it counts as hung …
START_MAX = 1200           # … but while it keeps writing to its log (a build, loading models) up to this
BUSY_LOG = 90              # "keeps writing": its log changed within this many seconds
HANG_AFTER = 120           # seconds without an answer, after it had worked, before it counts as frozen
RETRY_EVERY = 300          # after MAX_REPAIRS quick tries in an hour: one more try every 5 minutes
MAX_REPAIRS = 4            # automatic repairs per app per hour (then it waits, so it never loops)
LOG_MAX = 10 * 1024 * 1024 # an app log bigger than this is rotated at the next start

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
        elif app.get("port"):
            app["preferred_port"] = int(app["port"])
        by_key[app["key"]] = app
    return cfg, by_key


def port_free(port):
    """True when nothing listens on this TCP port (checked on all interfaces and on loopback)."""
    for host in ("0.0.0.0", "127.0.0.1"):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        if os.name == "nt":      # on Windows SO_REUSEADDR would bind over a port in use
            s.setsockopt(socket.SOL_SOCKET, getattr(socket, "SO_EXCLUSIVEADDRUSE", socket.SO_REUSEADDR), 1)
        else:                    # same as the servers themselves (ignores TIME_WAIT leftovers)
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind((host, port))
        except OSError:
            return False
        finally:
            s.close()
    return True


def next_free_port(preferred, avoid=()):
    for port in range(preferred, preferred + PORT_TRIES):
        if port not in avoid and port_free(port):
            return port
    raise RuntimeError(f"no free port in {preferred}-{preferred + PORT_TRIES - 1}")


def port_file(key):
    return os.path.join(LOG_DIR, f"{key}.port")


def app_url(app, host="localhost"):
    return f"http://{host}:{app['port']}{app.get('path', '/')}"


def load_config_env():
    """Read config.env (KEY="value" lines) into the environment, unless already set.
    start.sh does this on Linux; doing it here too makes Windows work the same way."""
    path = os.path.join(ROOT, "config.env")
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, _, val = line.partition("=")
                os.environ.setdefault(key.strip(), val.strip().strip('"').strip("'"))
    except OSError:
        pass


def _py_ok(exe):
    """True when exe is a Python 3.11 or newer (EDGE AI needs it)."""
    try:
        return subprocess.run([exe, "-c", "import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)"],
                              capture_output=True, timeout=10).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def find_python():
    """EDGEAI_PYTHON if it is 3.11+, else the newest pyenv 3.x, python3.13/3.12/3.11, this Python."""
    cands = [os.environ.get("EDGEAI_PYTHON") or ""]
    pyenv = os.path.join(os.path.expanduser("~"), ".pyenv", "versions")
    if os.path.isdir(pyenv):
        def ver(d):
            return tuple(int(x) if x.isdigit() else 0 for x in d.split("."))
        for d in sorted((d for d in os.listdir(pyenv) if d.startswith("3.")), key=ver, reverse=True):
            cands.append(os.path.join(pyenv, d, "bin", "python3"))
    cands += ["python3.13", "python3.12", "python3.11", sys.executable]
    for c in cands:
        exe = c if os.path.isfile(c) else (shutil.which(c) if c else None)
        if exe and _py_ok(exe):
            return exe
    return os.environ.get("EDGEAI_PYTHON") if shutil.which(os.environ.get("EDGEAI_PYTHON") or "-") else sys.executable


NODE_MIN = (22, 5)          # the Digital Twin needs node:sqlite (Node 22.5+)
_node_bin_cache = None


def _node_version(exe):
    try:
        out = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=10).stdout.strip()
        return tuple(int(x) for x in out.lstrip("v").split(".")[:2])
    except (OSError, subprocess.SubprocessError, ValueError):
        return (0, 0)


def find_node_bin():
    """Folder of a Node.js 22.5+: EDGEAI_NODE_BIN, else nvm / volta / fnm installs of this user
    (newest first), else the node on PATH. The systemd service has a short PATH without nvm,
    which is why the Digital Twin did not start after a reboot. '' when none is found."""
    global _node_bin_cache
    if _node_bin_cache is not None:
        return _node_bin_cache
    exe_name = "node.exe" if os.name == "nt" else "node"
    home = os.path.expanduser("~")
    cands = [os.environ.get("EDGEAI_NODE_BIN") or ""]
    for root in (os.path.join(home, ".nvm", "versions", "node"),
                 os.path.join(home, ".local", "share", "fnm", "node-versions")):
        if os.path.isdir(root):
            vers = sorted(os.listdir(root), key=lambda d: tuple(int(x) if x.isdigit() else 0
                                                                  for x in d.lstrip("v").split(".")), reverse=True)
            for d in vers:
                cands += [os.path.join(root, d, "bin"), os.path.join(root, d, "installation", "bin")]
    cands += [os.path.join(home, ".volta", "bin"), "/usr/local/bin", "/usr/bin"]
    on_path = shutil.which("node")
    if on_path:
        cands.append(os.path.dirname(on_path))
    for d in cands:
        if d and os.path.isfile(os.path.join(d, exe_name)) and _node_version(os.path.join(d, exe_name)) >= NODE_MIN:
            _node_bin_cache = d
            return d
    if os.environ.get("EDGEAI_NODE_BIN") and os.path.isdir(os.environ["EDGEAI_NODE_BIN"]):
        _node_bin_cache = os.environ["EDGEAI_NODE_BIN"]
    else:
        _node_bin_cache = ""
        log("no Node.js 22.5 or newer found: the Digital Twin will not start (set EDGEAI_NODE_BIN in config.env)")
    return _node_bin_cache


def tool_paths():
    """Interpreters used for {python} / {npm}; override with EDGEAI_PYTHON / EDGEAI_NODE_BIN.
    A setting that does not exist on this computer (e.g. a Linux path on Windows) is ignored."""
    python = find_python()
    node_bin = find_node_bin()
    npm_name = "npm.cmd" if os.name == "nt" else "npm"
    npm = os.path.join(node_bin, npm_name) if node_bin else (shutil.which("npm") or npm_name)
    return {"{python}": python, "{npm}": npm}


def probe(url, expect=None, timeout=PROBE_TIMEOUT):
    """True when the program at url answers. With 'expect', the answer must be 200 and
    contain that text, so another program on the same port is never mistaken for the app."""
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return expect is None or expect in r.read(65536).decode("utf-8", "replace")
    except urllib.error.HTTPError:
        return expect is None
    except Exception:
        return False


def probe_app(app, port=None, timeout=PROBE_TIMEOUT):
    if app.get("port") is None and port is None:
        return probe(app["url"], timeout=timeout)
    url = f"http://127.0.0.1:{port or app['port']}{app.get('probe') or app.get('path', '/')}"
    return probe(url, app.get("expect"), timeout)


# What a failed app's log says → (plain-language cause, what to do). First match wins.
DIAGNOSES = [
    (r"No space left on device", "the disk is full", "deps"),
    (r"Python 3\.11 or newer is needed", "it was started with a too old Python", "deps"),
    (r"No module named|ModuleNotFoundError|ImportError|cannot import name|DistributionNotFound|"
     r"(venv|\.venv)/bin/python.*(No such file|not found)|bad interpreter",
     "Python libraries are missing or broken", "deps"),
    (r"Cannot find module|MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|vite: not found|npm ERR!|sh: \d+: \w+: not found",
     "Node.js packages are missing or broken", "node"),
    (r"Build failed", "the dashboard build failed", "build"),
    (r"Permission denied: '/dev/tty|could not open port|SerialException|/dev/tty(ACM|USB)\d.*(denied|busy|No such)",
     "the Arduino could not be used", "simulate"),
    (r"Address already in use|address already in use|No free port", "its port was busy", "restart"),
]


def diagnose(text, app):
    import re
    for pattern, reason, action in DIAGNOSES:
        if re.search(pattern, text):
            if action == "simulate" and not app.get("fallback_args"):
                action = "restart"
            return reason, action
    return "it stopped unexpectedly", "restart"


def repair_log(msg):
    log(f"[repair] {msg}")
    try:
        with open(os.path.join(LOG_DIR, "repair.log"), "a", encoding="utf-8") as f:
            f.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}\n")
    except OSError:
        pass


class AppManager:
    def __init__(self, apps):
        self.apps = apps
        self.procs = {}          # key -> Popen
        self.started_at = {}     # key -> time the launcher started it
        self.lock = threading.Lock()
        self.wanted = set()      # apps the watchdog keeps running
        self.repairing = set()   # apps being repaired right now
        self.repairs = {}        # key -> times of the automatic repairs
        self.note = {}           # key -> last repair message, shown on the dashboard
        self.last_ok = {}        # key -> last time the watchdog saw it answer
        os.makedirs(LOG_DIR, exist_ok=True)

    def _expand(self, args, cwd=None):
        tools = tool_paths()
        out = [tools.get(a, a) for a in args]
        # "./run.sh" or "run.bat": run the file in the app's folder (Windows does not look there)
        if out and cwd and not os.path.isabs(out[0]) and os.path.isfile(os.path.join(cwd, out[0])):
            out[0] = os.path.normpath(os.path.join(cwd, out[0]))
        return out

    @staticmethod
    def _cmd(app, name="cmd"):
        """The command for this operating system: 'cmd_windows' on Windows when given."""
        if os.name == "nt" and app.get(name + "_windows"):
            return app[name + "_windows"]
        return app.get(name)

    def _env(self, app):
        env = dict(os.environ)
        env.setdefault("PYTHONUTF8", "1")         # Windows: UTF-8 files and logs, not cp1252
        env.setdefault("PYTHONIOENCODING", "utf-8")
        node_bin = find_node_bin()
        if node_bin:
            env["PATH"] = node_bin + os.pathsep + env.get("PATH", "")
        # Offline: nothing an app does may try the internet (pip / npm / model hubs)
        env.update({"PIP_NO_INDEX": "1", "PIP_DISABLE_PIP_VERSION_CHECK": "1",
                    "npm_config_offline": "true", "npm_config_audit": "false", "npm_config_fund": "false",
                    "npm_config_update_notifier": "false", "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"})
        wheels = os.path.join(DEPS_DIR, "wheels", app.get("deps_key", app["key"]))
        if os.path.isdir(wheels):
            env["PIP_FIND_LINKS"] = wheels
        env.update(app.get("env", {}))
        return env

    def _sync_port(self, app):
        """Pick up the port the app reported (it may have moved on if its port was taken)."""
        try:
            with open(port_file(app["key"])) as f:
                port = int(f.read().strip())
            if port != app["port"]:
                log(f"{app['key']} is on port {port}")
                app["port"] = port
        except (OSError, ValueError):
            pass

    def _ports_in_use(self, except_key):
        """Ports given to (or preferred by) the other apps, so two apps never get the same one."""
        out = set()
        for k, a in self.apps.items():
            if k != except_key and a.get("port"):
                out.update({a["port"], a.get("preferred_port", a["port"])})
        return out

    def status(self, key):
        app = self.apps[key]
        if app.get("static"):
            return "online"
        if key in self.repairing:
            return "repairing"
        if app.get("port") is not None:
            self._sync_port(app)
        if probe_app(app):
            # an app made of several programs (EDGE AI: page + backend) is only up when all are
            for dep in app.get("requires", []):
                dst = self.status(dep)
                if dst != "online":
                    return "repairing" if dst == "repairing" else "starting"
            return "online"
        if app.get("external"):
            return "offline"
        p = self.procs.get(key)
        if p and p.poll() is None:
            return "starting"
        if p and p.poll() is not None:
            # the watchdog will repair it: tell the dashboard to wait instead of giving up
            return "repairing" if self._can_repair(key) else "crashed"
        return "stopped"

    def start(self, key, _repair=False):
        app = self.apps[key]
        if app.get("static") or app.get("external"):
            return self.status(key)
        if key in self.repairing and not _repair:
            return "repairing"
        self.wanted.add(key)
        for dep in app.get("requires", []):       # e.g. EDGE AI's backend, before its page
            if dep not in self.repairing:
                self.start(dep)
        with self.lock:
            p = self.procs.get(key)
            if p and p.poll() is None:
                self._sync_port(app)
                return "online" if probe_app(app) else "starting"
            # Already running (e.g. as its own service), on its last port or its preferred one?
            for port in dict.fromkeys(filter(None, (app.get("port"), app.get("preferred_port")))):
                if probe_app(app, port):
                    app["port"] = port
                    return "online"
            cwd = os.path.join(ROOT, app["cwd"])
            logpath = os.path.join(LOG_DIR, f"{key}.log")
            try:                                   # keep logs from filling the disk
                if os.path.getsize(logpath) > LOG_MAX:
                    os.replace(logpath, logpath + ".1")
            except OSError:
                pass
            logf = open(logpath, "ab")
            logf.write(f"\n===== started by the launcher {time.strftime('%Y-%m-%d %H:%M:%S')} =====\n".encode())
            logf.flush()
            env = self._env(app)
            if app.get("preferred_port"):
                pref = app["preferred_port"]
                port = next_free_port(pref, self._ports_in_use(key) - {pref})
                if port != pref:
                    log(f"port {pref} is taken by another program; {key} uses {port}")
                app["port"] = port
                env[app.get("port_env", "PORT")] = str(port)
                env["EDGEAI_PORT_FILE"] = port_file(key)
            for var, dep in app.get("dep_env", {}).items():          # port of the app it requires
                env[var] = str(self.apps[dep].get("port") or self.apps[dep].get("preferred_port"))
            for var, dep in app.get("dep_port_file_env", {}).items():  # ... and where it writes it
                env[var] = port_file(dep)
                try:
                    os.remove(port_file(key))
                except OSError:
                    pass
            marker = app.get("setup_marker")
            cmd = self._expand(self._cmd(app), cwd) + list(app.get("_extra_args", []))
            if app.get("setup") and marker and not os.path.exists(os.path.join(cwd, marker)):
                # first run: install dependencies, then start (works on Linux and Windows)
                setup = self._expand(self._cmd(app, "setup"), cwd)
                chain = ("import subprocess, sys; a = sys.argv[1:]; i = a.index('--'); "
                         "r = subprocess.call(a[:i]); sys.exit(r or subprocess.call(a[i + 1:]))")
                cmd = [sys.executable, "-c", chain, *setup, "--", *cmd]
            log(f"starting {key}: {' '.join(cmd)} (in {cwd})")
            kwargs = {"start_new_session": True} if os.name != "nt" else {
                "creationflags": subprocess.CREATE_NEW_PROCESS_GROUP
                | getattr(subprocess, "CREATE_NO_WINDOW", 0)}   # no console window per app
            self.procs[key] = subprocess.Popen(cmd, cwd=cwd, env=env, stdout=logf,
                                               stderr=subprocess.STDOUT, **kwargs)
            self.started_at[key] = time.time()
            return "starting"

    def stop(self, key, keep_wanted=False):
        if not keep_wanted:
            self.wanted.discard(key)
        with self.lock:
            p = self.procs.pop(key, None)
        if not p or p.poll() is not None:
            return
        log(f"stopping {key}")
        try:
            if os.name != "nt":
                os.killpg(p.pid, signal.SIGTERM)
            else:   # terminate() would leave the children (node, python) running
                subprocess.run(["taskkill", "/T", "/F", "/PID", str(p.pid)],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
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
        self.wanted.clear()
        for key in list(self.procs):
            self.stop(key)

    # ---------------- self-repair ----------------
    def _can_repair(self, key):
        recent = [t for t in self.repairs.get(key, []) if time.time() - t < 3600]
        self.repairs[key] = recent
        if not (AUTOFIX and key in self.wanted):
            return False
        # a few quick tries, then one try every 5 minutes (never a tight loop, never given up for good)
        return len(recent) < MAX_REPAIRS or time.time() - max(recent) > RETRY_EVERY

    def _log_busy(self, key):
        try:
            return time.time() - os.path.getmtime(os.path.join(LOG_DIR, f"{key}.log")) < BUSY_LOG
        except OSError:
            return False

    def _log_tail(self, key, size=24000):
        """The log since the launcher last started the app (its last ~24 kB)."""
        try:
            with open(os.path.join(LOG_DIR, f"{key}.log"), "rb") as f:
                f.seek(0, os.SEEK_END)
                f.seek(max(0, f.tell() - size))
                text = f.read().decode("utf-8", "replace")
        except OSError:
            return ""
        return text.rsplit("===== started by the launcher", 1)[-1]

    def heal(self, key, why):
        app = self.apps[key]
        if key in self.repairing:
            return
        self.repairing.add(key)
        try:
            self.repairs.setdefault(key, []).append(time.time())
            tries = len(self.repairs[key])
            reason, action = diagnose(self._log_tail(key), app)
            if why == "hung":
                reason, action = "it did not answer", "restart"
            # the same cure did not help last time → try the full offline repair once
            if tries >= 2 and action == "restart" and self.note.get(key, "").startswith(reason):
                action = "all"
            repair_log(f"{key}: {reason} → {action} (attempt {tries} this hour)")
            self.note[key] = f"{reason}; fixing it by itself…"
            self.stop(key, keep_wanted=True)
            if action in ("deps", "node", "build", "all"):
                script = os.path.join(ROOT, "deploy", "repair.sh")
                if os.name != "nt" and os.path.isfile(script):
                    with open(os.path.join(LOG_DIR, "repair.log"), "ab") as out:
                        rc = subprocess.call(["bash", script, app.get("deps_key", key), "all" if action == "all" else action],
                                             cwd=ROOT, stdout=out, stderr=subprocess.STDOUT, timeout=1800)
                    repair_log(f"{key}: repair.sh {'fixed it' if rc == 0 else 'could not fix everything'}")
            elif action == "simulate":
                app["_extra_args"] = app["fallback_args"]
                repair_log(f"{key}: started with its simulator instead ({' '.join(app['fallback_args'])})")
            time.sleep(2)
            self.start(key, _repair=True)
            self.note[key] = reason + (" — switched to simulated data" if action == "simulate" else " — repaired and restarted")
        except Exception as e:      # never let the watchdog die
            repair_log(f"{key}: repair failed: {e}")
        finally:
            self.repairing.discard(key)

    def watchdog(self):
        """Every 15 s: restart / repair wanted apps that crashed or never came up."""
        while True:
            time.sleep(15)
            for key in list(self.wanted):
                app = self.apps[key]
                if key in self.repairing or not app.get("cmd"):
                    continue
                try:
                    if app.get("port") is not None:
                        self._sync_port(app)
                    if probe_app(app, timeout=10):     # patient: a busy Jetson answers slowly
                        self.last_ok[key] = time.time()
                        last = max(self.repairs.get(key, [0]) or [0])
                        if self.note.get(key) and time.time() - last > 600:
                            self.note.pop(key, None)      # healthy for 10 minutes: forget the note
                        continue
                    p = self.procs.get(key)
                    if p and p.poll() is None:
                        since = self.started_at.get(key, 0)
                        if self.last_ok.get(key, 0) > since:     # it worked, then froze: act sooner
                            if time.time() - self.last_ok[key] < HANG_AFTER:
                                continue
                        elif time.time() - since < START_GRACE:
                            continue          # still starting
                        elif time.time() - since < START_MAX and self._log_busy(key):
                            continue          # still working on its start (build, models): never kill that
                        why = "hung"
                    else:
                        why = "crashed"
                    if self._can_repair(key):
                        threading.Thread(target=self.heal, args=(key, why), daemon=True).start()
                    elif AUTOFIX and key in self.wanted and not self.note.get(key, "").startswith("did not stay up"):
                        self.note[key] = ("did not stay up after several repairs — see logs/" + key +
                                          ".log; it tries again every 5 minutes")
                        repair_log(f"{key}: {self.note[key]}")
                except Exception as e:
                    log(f"watchdog: {key}: {e}")


load_config_env()
AUTOFIX = os.environ.get("EDGEAI_AUTOFIX", "yes").lower() != "no"
CFG, APPS = load_config()
MANAGER = AppManager(APPS)


def public_app(app, status):
    keys = ("key", "name", "desc", "tech", "url", "external", "port", "path")
    out = {k: app[k] for k in keys if k in app}
    if app.get("port") and not app.get("static"):
        out["url"] = app_url(app)
    out["status"] = status
    out["managed"] = bool(app.get("cmd"))
    if MANAGER.note.get(app["key"]):
        out["note"] = MANAGER.note[app["key"]]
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
            keys = [k for k in APPS if not APPS[k].get("hidden")]    # hidden: no card (EDGE AI backend)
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
            st = MANAGER.status(key)
            return self._json({"key": key, "status": st, "url": public_app(APPS[key], st).get("url"),
                               "port": APPS[key].get("port"), "note": MANAGER.note.get(key, "")})
        if path == "/api/health":
            return self._json({"ok": True})
        return self._static(path)

    def do_POST(self):
        parts = urlparse(self.path).path.strip("/").split("/")
        # api/apps/<key>/<action>
        if len(parts) == 4 and parts[:2] == ["api", "apps"] and parts[2] in APPS:
            key, action = parts[2], parts[3]
            if action == "start":
                try:
                    st = MANAGER.start(key)
                except RuntimeError as e:          # no free port at all
                    log(f"{key}: {e}")
                    return self._json({"key": key, "status": "offline", "error": str(e)})
                return self._json({"key": key, "status": st, "port": APPS[key].get("port")})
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
    for stream in (sys.stdout, sys.stderr):       # Windows consoles default to cp1252
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    host = os.environ.get("EDGEAI_HOST", "127.0.0.1")
    preferred = int(os.environ.get("EDGEAI_PORT", CFG.get("dashboard_port", 8090)))
    app_ports = {a["preferred_port"] for a in APPS.values() if a.get("preferred_port")}
    server = None
    for port in range(preferred, preferred + PORT_TRIES):
        if port != preferred and port in app_ports:
            continue
        try:
            server = ThreadingHTTPServer((host, port), Handler)
            break
        except OSError:
            log(f"port {port} is taken by another program, trying the next one")
    if server is None:
        sys.exit(f"[launcher] no free port in {preferred}-{preferred + PORT_TRIES - 1}")
    server.daemon_threads = True
    os.makedirs(LOG_DIR, exist_ok=True)
    with open(os.path.join(LOG_DIR, "dashboard.port"), "w") as f:   # read by deploy/kiosk.sh
        f.write(str(port))

    def shutdown(*_):
        log("shutting down, stopping apps …")
        MANAGER.stop_all()
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)

    # Start apps at boot so opening them is instant: EDGEAI_PRELOAD="all" or "digital_twin,edge_ai"
    pre = os.environ.get("EDGEAI_PRELOAD", "").strip()
    keys = [k for k, a in APPS.items() if a.get("cmd")] if pre.lower() == "all" else \
           [k.strip() for k in pre.split(",") if k.strip() in APPS]

    def preload():
        for key in keys:                 # one after the other, so the Jetson is not flooded
            try:
                MANAGER.start(key)
            except RuntimeError as e:
                log(f"{key}: {e}")
            time.sleep(4)
    threading.Thread(target=preload, daemon=True).start()
    threading.Thread(target=MANAGER.watchdog, daemon=True).start()

    log(f"dashboard on http://{host}:{port}/")
    server.serve_forever()
    MANAGER.stop_all()


if __name__ == "__main__":
    main()
