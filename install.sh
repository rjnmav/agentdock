#!/usr/bin/env bash
# Installs or updates AgentDock for the current user. No sudo, nothing outside your home folder.
#   curl -fsSL https://github.com/rjnmav/agentdock/releases/latest/download/install.sh | bash
# Set AGENTDOCK_VERSION=v0.2.0 to choose a version.
set -euo pipefail

say() { printf '%s\n' "$*"; }
die() { printf 'AgentDock: %s\n' "$*" >&2; exit 1; }
# Moves the link in one step, so there is never a moment without a version.
point() { ln -sfn "versions/$1" "$lib/.current.new" && mv -Tf "$lib/.current.new" "$lib/current"; }

main() {
  base=${AGENTDOCK_DOWNLOAD:-https://github.com/rjnmav/agentdock/releases}
  lib="$HOME/.local/lib/agentdock"
  bin="$HOME/.local/bin"

  [ "$(id -u)" != 0 ] || die 'run this as your normal user, not with sudo'
  [ "$(uname -s)" = Linux ] || die 'only Linux is supported for now'
  case "$(uname -m)" in x86_64) arch=x64 ;; aarch64 | arm64) arch=arm64 ;; *) die "no download for $(uname -m)" ;; esac
  for c in curl tar sha256sum systemctl readlink; do command -v "$c" >/dev/null || die "$c is needed but was not found"; done
  libc=$(getconf GNU_LIBC_VERSION 2>/dev/null | cut -d' ' -f2) || true
  { [ -n "$libc" ] && [ "$(printf '2.28\n%s\n' "$libc" | sort -V | head -n1)" = 2.28 ]; } || die 'this needs glibc 2.28 or newer (Alpine is not supported)'
  systemctl --user show-environment >/dev/null 2>&1 || die 'your systemd user session is not running. Log in normally (not with su) and try again'

  tag=${AGENTDOCK_VERSION:-}
  if [ -z "$tag" ]; then
    tag=$(curl -fsSL -o /dev/null -w '%{url_effective}' "$base/latest") || die 'could not reach GitHub'
    tag=${tag##*/}
  fi
  printf '%s' "$tag" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$' || die "no release was found (got \"$tag\")"
  version=${tag#v}
  previous=$(basename "$(readlink "$lib/current" 2>/dev/null || true)")
  [ ! -e "$bin/agentdock" ] || [ -L "$bin/agentdock" ] || die "$bin/agentdock exists and is not a link made by AgentDock"

  if [ "$previous" = "$version" ] && [ -x "$lib/current/node" ]; then
    say "AgentDock $version is already installed."
  else
    mkdir -p "$lib/versions" "$bin"
    tmp=$(mktemp -d "$lib/.download.XXXXXX")
    trap 'rm -rf "$tmp"' EXIT
    file="agentdock-$version-linux-$arch.tar.gz"
    say "Downloading AgentDock $version…"
    curl -fL --retry 3 --progress-bar -o "$tmp/$file" "$base/download/$tag/$file" || die 'the download failed'
    curl -fsSL --retry 3 -o "$tmp/SHA256SUMS" "$base/download/$tag/SHA256SUMS" || die 'the checksum could not be downloaded'
    (cd "$tmp" && grep -F "  $file" SHA256SUMS | sha256sum -c --quiet --strict -) >/dev/null 2>&1 || die 'the download is damaged (wrong checksum). Nothing was changed'
    mkdir "$tmp/new"
    tar -xzf "$tmp/$file" -C "$tmp/new" --strip-components=1 --no-same-owner
    [ "$("$tmp/new/bin/agentdock" version)" = "$version" ] || die 'the downloaded program does not run here. Nothing was changed'
    rm -rf "$lib/versions/$version"
    mv "$tmp/new" "$lib/versions/$version"
    point "$version"
  fi
  ln -sfn "$lib/current/bin/agentdock" "$bin/agentdock"

  if "$bin/agentdock" ready; then
    if [ "$previous" != "$version" ]; then
      if ! { "$bin/agentdock" restart --yes </dev/null && "$bin/agentdock" health; }; then
        [ -n "$previous" ] && [ -d "$lib/versions/$previous" ] || die 'AgentDock did not start. See: agentdock logs'
        point "$previous"
        { "$bin/agentdock" restart --yes </dev/null && "$bin/agentdock" health; } || die "neither $version nor $previous started. See: agentdock logs"
        rm -rf "$lib/versions/$version"
        die "version $version did not start, so $previous was put back and is running"
      fi
      # Keeps the version before this one, and removes older ones.
      for d in "$lib"/versions/*; do case "${d##*/}" in "$version" | "$previous") ;; *) rm -rf "$d" ;; esac; done
      say "AgentDock $version is running."
    fi
  elif { : </dev/tty; } 2>/dev/null; then
    "$bin/agentdock" setup </dev/tty
  else
    say 'Installed. To finish, run: agentdock setup'
  fi
  case ":$PATH:" in *":$bin:"*) ;; *) say "To use the agentdock command, add $bin to your PATH, or log out and in again." ;; esac
}
main "$@"
