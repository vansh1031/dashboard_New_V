#!/usr/bin/env bash
# One-time setup on Jetson AGX Orin (JetPack 6.x, Ubuntu 22.04).
# Usage:  bash scripts/setup_jetson.sh [--clip] [--vlm]
set -euo pipefail
cd "$(dirname "$0")/.."

WANT_CLIP=0; WANT_VLM=0
for a in "$@"; do
  case $a in --clip) WANT_CLIP=1 ;; --vlm) WANT_VLM=1 ;; esac
done

echo "== System packages"
sudo apt-get update
sudo apt-get install -y python3-venv python3-pip python3-opencv ffmpeg

echo "== Python venv (inherits JetPack's OpenCV / PyTorch via --system-site-packages)"
python3 -m venv --system-site-packages .venv
source .venv/bin/activate
pip install --upgrade pip
# Use JetPack's CUDA-enabled OpenCV instead of the pip wheel
grep -v '^opencv-python' requirements.txt > /tmp/req-jetson.txt
pip install -r /tmp/req-jetson.txt

if [[ $WANT_CLIP == 1 ]]; then
  echo "== CLIP backend"
  if ! python -c "import torch, sys; sys.exit(0 if torch.cuda.is_available() else 1)" 2>/dev/null; then
    echo "!! A CUDA-enabled PyTorch for your JetPack version is not installed."
    echo "   Install NVIDIA's Jetson wheel first (see NVIDIA 'PyTorch for Jetson' docs /"
    echo "   Jetson AI Lab pip index), then re-run with --clip. Do NOT 'pip install torch'"
    echo "   from PyPI on Jetson - that gives a CPU-only build."
  else
    pip install "transformers>=4.40" pillow
    python -c "from transformers import CLIPModel, CLIPProcessor as P; m='openai/clip-vit-base-patch32'; CLIPModel.from_pretrained(m); P.from_pretrained(m); print('CLIP downloaded')"
  fi
fi

if [[ $WANT_VLM == 1 ]]; then
  echo "== Ollama + vision-language model"
  command -v ollama >/dev/null || curl -fsSL https://ollama.com/install.sh | sh
  ollama pull "${VLM_MODEL:-qwen2.5vl:3b}"
fi

echo "== Firewall: allow Tello video (UDP 11111) and state (UDP 8890) if ufw is active"
if command -v ufw >/dev/null && sudo ufw status | grep -q active; then
  sudo ufw allow 11111/udp; sudo ufw allow 8890/udp; sudo ufw allow 8000/tcp
fi

echo "Done. Start with:  ./run.sh            (simulator)"
echo "                   DRONE_MODE=tello ./run.sh"
