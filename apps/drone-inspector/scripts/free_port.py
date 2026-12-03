"""Print the first free TCP port at or above the preferred one:  free_port.py <host> <preferred>"""
import os
import socket
import sys

host, preferred = sys.argv[1], int(sys.argv[2])
for port in range(preferred, preferred + 50):
    ok = True
    for addr in {host, "0.0.0.0", "127.0.0.1"}:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            # Windows: SO_REUSEADDR would bind over a port that is in use, so bind exclusively there
            s.setsockopt(socket.SOL_SOCKET, getattr(socket, "SO_EXCLUSIVEADDRUSE", socket.SO_REUSEADDR) if os.name == "nt" else socket.SO_REUSEADDR, 1)
            try:
                s.bind((addr, port))
            except OSError:
                ok = False
                break
    if ok:
        if port != preferred:
            print(f"Port {preferred} is taken by another program - using {port} instead.", file=sys.stderr)
        print(port)
        sys.exit(0)
sys.exit(f"No free port in {preferred}-{preferred + 49}")
