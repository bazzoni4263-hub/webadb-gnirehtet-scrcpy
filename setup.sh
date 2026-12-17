#!/usr/bin/env bash
set -e
# gnirehtet relay server (Rust build)
mkdir -p tools && cd tools
curl -fL -o gnirehtet.zip https://github.com/Genymobile/gnirehtet/releases/download/v2.5.1/gnirehtet-rust-linux64-v2.5.1.zip
unzip -o gnirehtet.zip && rm gnirehtet.zip
cd ..
(cd bridge && npm install --no-audit --no-fund)
# scrcpy + adb from the bundled official release (vendor/), no apt needed
mkdir -p tools/scrcpy && tar xzf vendor/scrcpy-linux-x86_64-v5.1.tar.gz -C tools/scrcpy --strip-components=1
sudo ln -sf "$PWD/tools/scrcpy/scrcpy" /usr/local/bin/scrcpy
sudo ln -sf "$PWD/tools/scrcpy/adb" /usr/local/bin/adb
# native scrcpy needs SDL libs
sudo apt-get update -y && sudo apt-get install -y libsdl2-2.0-0 libavcodec61 libavformat61 libavutil59 libusb-1.0-0 || true
