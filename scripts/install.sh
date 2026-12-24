#!/usr/bin/env bash
# LSEB (Linux Totally Safe Exam Browser) installer for Linux.
# Usage: curl -fsSL https://raw.githubusercontent.com/catursetyo/LSEB/main/scripts/install.sh | bash

set -euo pipefail

REPO="catursetyo/LSEB"
API_URL="https://api.github.com/repos/${REPO}/releases/latest"
APP_NAME="Safe Exam Browser"

info()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
err()   { printf '\033[1;31mError:\033[0m %s\n' "$*" >&2; exit 1; }

require() { command -v "$1" >/dev/null 2>&1 || err "missing required command: $1"; }

[ "$(uname -s)" = "Linux" ] || err "LSEB is dedicated to Linux only (detected: $(uname -s))."
require curl

TMP_DIR=""
trap 'rm -rf "$TMP_DIR"' EXIT

# Fetch download URL for a given asset extension (e.g. "\.AppImage").
# Uses GH_TOKEN/GITHUB_TOKEN for auth when set (avoids API rate limits in CI).
asset_url() {
    local auth=()
    local token="${GH_TOKEN:-${GITHUB_TOKEN:-}}"
    [ -n "$token" ] && auth=(-H "Authorization: Bearer $token")
    curl -fsSL "${auth[@]}" -H 'Accept: application/vnd.github+json' "$API_URL" \
        | grep -o '"browser_download_url": *"[^"]*'"$1"'"' \
        | head -1 \
        | sed 's/.*"\(http[^"]*\)"$/\1/'
}

download() {
    local url="$1" dest="$2"
    info "Downloading $(basename "$url")"
    curl -fSL --progress-bar -o "$dest" "$url"
}

install_appimage() {
    local url bin
    url="$(asset_url '\.AppImage')"
    [ -n "$url" ] || err "no .AppImage asset found in latest release"
    bin="${HOME}/.local/bin"
    mkdir -p "$bin"
    download "$url" "$bin/lseb"
    chmod +x "$bin/lseb"
    info "Installed AppImage to $bin/lseb"
    case ":$PATH:" in
        *":$bin:"*) ;;
        *) printf 'Note: add %s to your PATH to run "lseb" from anywhere.\n' "$bin" ;;
    esac
    printf 'Note: AppImage requires FUSE (install "fuse" or "libfuse2" if it fails to launch).\n'
}

install_linux() {
    TMP_DIR="$(mktemp -d)"

    if [ "${LSEB_INSTALL_METHOD:-}" = "appimage" ]; then
        install_appimage
        return
    fi

    if command -v apt-get >/dev/null 2>&1; then
        local url
        url="$(asset_url '\.deb')"
        if [ -n "$url" ]; then
            download "$url" "$TMP_DIR/lseb.deb"
            info "Installing .deb (sudo required)"
            sudo apt-get install -y "$TMP_DIR/lseb.deb"
            info "Done. Launch \"$APP_NAME\" from your applications menu."
            return
        fi
    elif command -v dnf >/dev/null 2>&1; then
        local url
        url="$(asset_url '\.rpm')"
        if [ -n "$url" ]; then
            download "$url" "$TMP_DIR/lseb.rpm"
            info "Installing .rpm (sudo required)"
            sudo dnf install -y "$TMP_DIR/lseb.rpm"
            info "Done. Launch \"$APP_NAME\" from your applications menu."
            return
        fi
    elif command -v yum >/dev/null 2>&1; then
        local url
        url="$(asset_url '\.rpm')"
        if [ -n "$url" ]; then
            download "$url" "$TMP_DIR/lseb.rpm"
            info "Installing .rpm (sudo required)"
            sudo yum install -y "$TMP_DIR/lseb.rpm"
            info "Done. Launch \"$APP_NAME\" from your applications menu."
            return
        fi
    fi

    # Fallback: AppImage into ~/.local/bin (works across all Linux distros without root).
    install_appimage
}

install_linux
