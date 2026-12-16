#!/usr/bin/env bash
set -e
# gnirehtet relay server (Rust build)
mkdir -p tools && cd tools
curl -fL -o gnirehtet.zip https://github.com/Genymobile/gnirehtet/releases/download/v2.5.1/gnirehtet-rust-linux64-v2.5.1.zip
unzip -o gnirehtet.zip && rm gnirehtet.zip
cd ..
(cd bridge && npm install --no-audit --no-fund)
# optional: native scrcpy + adb inside codespace (only useful for network adb)
sudo apt-get update -y && sudo apt-get install -y adb scrcpy || true
