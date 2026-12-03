#!/usr/bin/env python3
"""Start the predictive maintenance web app.

    python3 run.py                 # Arduino if plugged in, otherwise simulator
    python3 run.py --simulate      # force simulator
    python3 run.py --port /dev/ttyACM0
"""
import argparse
import os
import sys

parser = argparse.ArgumentParser(description="Jetson predictive maintenance server")
parser.add_argument("--simulate", action="store_true", help="use the built-in machine simulator")
parser.add_argument("--port", help="Arduino serial port, e.g. /dev/ttyACM0")
parser.add_argument("--host", default=None)
parser.add_argument("--http-port", type=int, default=None)
args = parser.parse_args()

from app.config import load_config  # noqa: E402
from app.server import create_app  # noqa: E402

cfg = load_config()
app = create_app()
if args.simulate or args.port:
    app.engine.start_source("simulator" if args.simulate else "serial", args.port)

host = args.host or cfg["server"].get("host", "0.0.0.0")
preferred = args.http_port or int(os.environ.get("PORT") or cfg["server"].get("port", 5000))


def _free(h, p):
    import socket
    for addr in {h, "0.0.0.0", "127.0.0.1"}:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            # Windows: SO_REUSEADDR would bind over a port that is in use, so bind exclusively there
            s.setsockopt(socket.SOL_SOCKET, getattr(socket, "SO_EXCLUSIVEADDRUSE", socket.SO_REUSEADDR) if os.name == "nt" else socket.SO_REUSEADDR, 1)
            try:
                s.bind((addr, p))
            except OSError:
                return False
    return True


# Adaptive port: the preferred port, or the next free one when another program holds it.
port = next((p for p in range(preferred, preferred + 50) if _free(host, p)), None)
if port is None:
    sys.exit(f"No free port in {preferred}-{preferred + 49}")
if port != preferred:
    print(f"Port {preferred} is taken by another program - using {port} instead.")
if os.environ.get("EDGEAI_PORT_FILE"):      # tells the EdgeAI dashboard where the app is
    with open(os.environ["EDGEAI_PORT_FILE"], "w") as f:
        f.write(str(port))
print(f"\n  Predictive maintenance dashboard: http://{host if host != '0.0.0.0' else '<jetson-ip>'}:{port}\n")

try:
    from waitress import serve
    serve(app, host=host, port=port, threads=8)
except ImportError:
    app.run(host=host, port=port, threaded=True, debug=False, use_reloader=False)
