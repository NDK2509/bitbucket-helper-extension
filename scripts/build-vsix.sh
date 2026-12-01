#!/usr/bin/env bash
# Build the extension and package it as a .vsix into ./out
#
# Usage: scripts/build-vsix.sh [options]
#   --skip-checks         skip typecheck/lint/tests (bundle + package only)
#   --install             install the .vsix into VS Code (`code` CLI)
#   --install-antigravity install the .vsix into the Antigravity IDE
#   --bump <part>         version bump before packaging: patch (default), minor, major
#   --no-bump             do not change the version
#
# Every build bumps the version in package.json/package-lock.json (after the checks
# pass), so the IDE always sees a new version when you reinstall.
#
# Env:
#   ANTIGRAVITY_CLI  path to the Antigravity IDE CLI wrapper
#                    (default: ~/Apps/Antigravity-IDE/bin/antigravity-ide,
#                     then `antigravity-ide` from PATH)
#
# After installing, reload the IDE window (Developer: Reload Window).
set -euo pipefail

cd "$(dirname "$0")/.."

SKIP_CHECKS=0
INSTALL_CODE=0
INSTALL_AGY=0
BUMP=patch
while [ $# -gt 0 ]; do
  arg="$1"; shift
  case "$arg" in
    --skip-checks) SKIP_CHECKS=1 ;;
    --install) INSTALL_CODE=1 ;;
    --install-antigravity) INSTALL_AGY=1 ;;
    --no-bump) BUMP=none ;;
    --bump)
      BUMP="${1:-}"; shift || true
      case "$BUMP" in patch|minor|major) ;; *) echo "--bump needs patch|minor|major" >&2; exit 2 ;; esac ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

if [ ! -d node_modules ]; then
  echo "==> Installing dependencies"
  npm ci
fi

if [ "$SKIP_CHECKS" -eq 0 ]; then
  echo "==> Typecheck, lint, tests"
  npm run typecheck
  npm run lint
  npm test
fi

if [ "$BUMP" != "none" ]; then
  OLD_VERSION=$(node -p "require('./package.json').version")
  npm version "$BUMP" --no-git-tag-version >/dev/null
  echo "==> Version ${OLD_VERSION} -> $(node -p "require('./package.json').version")"
fi

NAME=$(node -p "require('./package.json').name")
VERSION=$(node -p "require('./package.json').version")
OUT="out/${NAME}-${VERSION}.vsix"
OUT_ABS="$(pwd)/${OUT}"

mkdir -p out
echo "==> Packaging ${OUT}"
# vscode:prepublish runs the production bundle (esbuild --production)
npx vsce package --allow-missing-repository --skip-license --out "$OUT"

echo "==> Built ${OUT_ABS}"

if [ "$INSTALL_CODE" -eq 1 ]; then
  echo "==> Installing into VS Code"
  code --install-extension "$OUT_ABS" --force
fi

if [ "$INSTALL_AGY" -eq 1 ]; then
  CLI="${ANTIGRAVITY_CLI:-$HOME/Apps/Antigravity-IDE/bin/antigravity-ide}"
  if [ ! -x "$CLI" ]; then
    CLI="$(command -v antigravity-ide || true)"
  fi
  if [ -z "$CLI" ]; then
    echo "Antigravity IDE CLI not found. Set ANTIGRAVITY_CLI to its bin/antigravity-ide path." >&2
    exit 1
  fi
  echo "==> Installing into Antigravity IDE (${CLI})"
  "$CLI" --install-extension "$OUT_ABS" --force
  echo "==> Done. Reload the Antigravity window to activate the new version."
fi
