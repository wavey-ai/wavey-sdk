#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "Building wavey-wasm (wasm32-unknown-unknown --release)..."
cargo build --release --target wasm32-unknown-unknown -p wavey-wasm

WASM_FILE="$ROOT/target/wasm32-unknown-unknown/release/wavey_wasm.wasm"
PKG_WEB="$ROOT/crates/wavey-wasm/pkg/web"
PKG_NODE="$ROOT/crates/wavey-wasm/pkg/nodejs"
PKG_BUNDLER="$ROOT/crates/wavey-wasm/pkg/bundler"

mkdir -p "$PKG_WEB" "$PKG_NODE" "$PKG_BUNDLER"

echo "Generating browser ES module bindings (pkg/web)..."
wasm-bindgen --target web --out-dir "$PKG_WEB" "$WASM_FILE"

echo "Generating Node.js bindings (pkg/nodejs)..."
wasm-bindgen --target nodejs --out-dir "$PKG_NODE" "$WASM_FILE"

echo "Generating bundler bindings (pkg/bundler)..."
wasm-bindgen --target bundler --out-dir "$PKG_BUNDLER" "$WASM_FILE"

ls -lh "$PKG_WEB"/*.wasm "$PKG_WEB"/*.js "$PKG_WEB"/*.d.ts
echo "WASM build complete!"
