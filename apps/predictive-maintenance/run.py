#!/usr/bin/env python3
"""Start the predictive maintenance web app.

    python3 run.py                 # Arduino if plugged in, otherwise simulator
    python3 run.py --simulate      # force simulator
    python3 run.py --port /dev/ttyACM0
"""
import argparse
import os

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
port = args.http_port or cfg["server"].get("port", 5000)
print(f"\n  Predictive maintenance dashboard: http://{host if host != '0.0.0.0' else '<jetson-ip>'}:{port}\n")

try:
    from waitress import serve
    serve(app, host=host, port=port, threads=8)
except ImportError:
    app.run(host=host, port=port, threaded=True, debug=False, use_reloader=False)
