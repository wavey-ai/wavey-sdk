#!/bin/sh
# Copies the soundkit-opus WASM build (1 ms Opus Custom + standard Opus decoder) next to the demo.
# Source: built from soundkit branch opus-custom-1ms (see ~/wavey.ai/cloud-kit/soundkit-opus-wasm/WAVEY.md).
set -e
src=${SOUNDKIT_OPUS_WASM:-$HOME/wavey.ai/cloud-kit/soundkit-opus-wasm}
dst=$(dirname "$0")/../demo/vendor/soundkit-opus
mkdir -p "$dst"
cp "$src/soundkit_opus.js" "$src/soundkit_opus_bg.wasm" "$dst/"
echo "vendored soundkit-opus WASM into $dst"
