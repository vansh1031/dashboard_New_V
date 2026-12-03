#!/usr/bin/env bash
# One-time setup on the Jetson AGX Orin (JetPack 5.x / 6.x, Ubuntu 20.04 / 22.04).
set -euo pipefail
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APP_DIR"

echo "==> System packages"
sudo apt-get update
sudo apt-get install -y python3-pip python3-venv python3-dev libopenblas-dev

echo "==> Serial port permission for $USER (log out/in afterwards)"
sudo usermod -aG dialout "$USER" || true

echo "==> Python virtual environment (uses system site-packages so JetPack's PyTorch is visible)"
python3 -m venv --system-site-packages .venv
source .venv/bin/activate
pip install --upgrade pip
pip install -r requirements.txt

python3 - <<'EOF'
try:
    import torch
    print("PyTorch", torch.__version__, "CUDA available:", torch.cuda.is_available())
except Exception:
    print("PyTorch not found: the LSTM (GPU) model will be hidden. See README.md to install NVIDIA's wheel.")
EOF

echo "==> Install systemd service (starts on boot)"
sed -e "s#__APP_DIR__#$APP_DIR#g" -e "s#__USER__#$USER#g" deploy/pdm.service | sudo tee /etc/systemd/system/pdm.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable --now pdm.service
echo
echo "Done. Open http://$(hostname -I | awk '{print $1}'):5000 from any PC on the same network."
