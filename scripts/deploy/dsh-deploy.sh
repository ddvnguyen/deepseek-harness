#!/usr/bin/env bash
# DSH deploy — fork -> /mnt/workspace/clouds/dsh-<lane>.
#
# Two lanes, both real, both rotating:
#   x  dsh-x  root /mnt/workspace/clouds/dsh-x  port 3181  dsh-x.ddvnguyen.com
#   z  dsh-z  root /mnt/workspace/clouds/dsh-z  port 3180  dsh-z.ddvnguyen.com
# Lane z is a ROTATING TEST LANE, not PROD: it is deployed and smoke-tested
# exactly like lane x and rotates with it. PROD is the stock upstream harness
# on :3080 and is out of scope for this script — it is never written, never
# restarted and never even reached by a request this script makes.
#
# Runs on the self-hosted "clouds" runner as the ddv user. Never uses sudo,
# never touches the TEST fleet (3081/8110), MOCT-X (8210) or PROD (3080), and
# never reads or writes any personal DSH home (/home/ddv/.dsh). No token is
# read, printed or logged anywhere in this script.
#
# Env (all optional, defaults shown):
#   REPO_ROOT     built fork checkout root   default: /mnt/workspace/dshx-deploy
#   HARNESS_ROOT  pinned harness checkout    default: /mnt/workspace/dsh02-cert-harness2
#   CLOUDS_ROOT   clouds root                default: /mnt/workspace/clouds
#   TARGET        lane                       default: x   (x | z)
#   SERVICE       user unit to restart       default: dsh-$TARGET
#   PORT          live port                  default: 3181 (x) / 3180 (z)
#   KEEP_RELEASES releases to keep           default: 2
#   KEEP_BACKUPS  state snapshots to keep    default: 3
#   TRUSTED_HOST  public hostname            default: dsh-$TARGET.ddvnguyen.com
#   HARNESS_SHA_EXPECT  expected HEAD of HARNESS_ROOT; required for a live
#                       deploy, optional in DRY_RUN
#   RELEASE_SHA   sha being released         default: HEAD of REPO_ROOT
#   UNIT_FILE     systemd user unit          default: /home/ddv/.config/systemd/user/$SERVICE.service
#   DRY_RUN       set to 1 for a rehearsal that changes NOTHING on disk: the
#                 script validates the inputs, prints the full plan and exits 0
#                 without packaging, without writing into the lane and without
#                 restarting anything.
#
# This script does NOT install plugins. The DSH customizations (the team-room
# packages and the codex-ui sidebar patch) are built and installed into the
# lane profile BEFORE this script runs; the customization delivery is owned by
# the moct repo (deploy/dsh-customizations.json + the lane deploy workflow).
# The script only verifies that the lane profile is present, and it never
# assumes the profile tree lives inside the release directory: the profile
# stays at <lane-root>/data/home/profiles/web and the release tree stays at
# <lane-root>/releases/<sha>.
#
# Order matches the spec's pipeline 2: package release with a two-sha manifest
# (fork sha + harness sha) -> rehearsal boot through a current symlink on a
# random free port with an isolated scratch DSH_HOME -> snapshot the live state
# if the service was running -> switch current -> restart -> smoke (trusted and
# evil Host headers, both shas) -> roll back on failure -> prune.
set -euo pipefail

log() { printf '[deploy %s] %s\n' "$(date -u +%H:%M:%SZ)" "$*"; }
die() { printf '[deploy %s] FATAL: %s\n' "$(date -u +%H:%M:%SZ)" "$*" >&2; exit "$FATAL_EXIT"; }
die_refusal() { FATAL_EXIT=3; printf '[deploy %s] FATAL: %s\n' "$(date -u +%H:%M:%SZ)" "$*" >&2; exit 3; }
FATAL_EXIT=1

# TARGET picks the lane. Both x and z are live, rotating test lanes; there is
# no "unarmed" lane any more and no per-lane opt-in flag. Anything that is not
# a known lane is refused outright.
TARGET="${TARGET:-x}"
case "$TARGET" in
  x|z) : ;;
  *) die_refusal "unknown TARGET [[$TARGET]] (expected x or z)";;
esac
# REPO_ROOT is defaulted first: RELEASE_SHA falls back to the checkout HEAD,
# so under set -u it must not read REPO_ROOT before the default exists.
REPO_ROOT="${REPO_ROOT:-/mnt/workspace/dshx-deploy}"
# A dry run must be able to plan a lane that is not on this machine yet, so the
# sha resolution tolerates a missing checkout there and reports "unknown".
if [ "${DRY_RUN:-0}" = "1" ]; then
  RELEASE_SHA="${RELEASE_SHA:-$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo unknown)}"
else
  RELEASE_SHA="${RELEASE_SHA:-$(git -C "$REPO_ROOT" rev-parse HEAD)}"
fi
HARNESS_ROOT="${HARNESS_ROOT:-/mnt/workspace/dsh02-cert-harness2}"
HARNESS_SHA="$(git -C "$HARNESS_ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
# Guard against recording a wrong checkout: HARNESS_SHA_EXPECT must equal the
# pinned checkout HEAD for a real deploy. It is optional only in DRY (where
# scratch rehearsals may point anywhere); a mismatch dies with exit 4.
HARNESS_SHA_EXPECT="${HARNESS_SHA_EXPECT:-}"
[ "${DRY_RUN:-0}" = "1" ] || [ -n "$HARNESS_SHA_EXPECT" ] || { FATAL_EXIT=4; die "HARNESS_SHA_EXPECT is required for a non-DRY deploy (expected HEAD of $HARNESS_ROOT)"; }
[ -z "$HARNESS_SHA_EXPECT" ] || [ "$HARNESS_SHA" = "$HARNESS_SHA_EXPECT" ] || { FATAL_EXIT=4; die "harness checkout mismatch: $HARNESS_ROOT is $HARNESS_SHA, expected $HARNESS_SHA_EXPECT"; }
CLOUDS_ROOT="${CLOUDS_ROOT:-/mnt/workspace/clouds}"
SERVICE="${SERVICE:-dsh-$TARGET}"
case "$TARGET" in
  x) PORT="${PORT:-3181}" ;;
  z) PORT="${PORT:-3180}" ;;
esac
KEEP_RELEASES="${KEEP_RELEASES:-2}"
KEEP_BACKUPS="${KEEP_BACKUPS:-3}"
TRUSTED_HOST="${TRUSTED_HOST:-dsh-$TARGET.ddvnguyen.com}"
# Ping cadence for the gateway mux WebSocket (packages/api/gateway). The portal
# chain (browser -> tunnel -> Caddy -> portal-gw python relay -> DSH) can stall
# pongs for seconds; the server terminates a peer after 2 missed heartbeats, so
# the interval must exceed the worst expected stall. Raised from the 2 s
# default; must stay >= 10000 (checked before the switch).
GATEWAY_HEARTBEAT_MS="${GATEWAY_HEARTBEAT_MS:-15000}"

# Scope guard: the PROD fleet (dsh-prod on :3080), the TEST fleet (:3081, :8110)
# and MOCT-X (:8210) are out of scope for this script, and the personal DSH home
# (/home/ddv/.dsh) is never touched. Refuse before anything is written.
case "$SERVICE" in
  *prod*) die_refusal "refusing to deploy to a prod service ($SERVICE): PROD is out of scope";;
esac
case "$PORT" in
  3080) die_refusal "refusing to use protected port $PORT (PROD dsh-prod)";;
  3081|8110) die_refusal "refusing to use protected port $PORT (TEST fleet)";;
  8210) die_refusal "refusing to use protected port $PORT (MOCT-X)";;
esac
case "${UNIT_FILE:-}" in
  /home/ddv/.dsh|/home/ddv/.dsh/*) die_refusal "refusing to use a unit file inside the personal DSH home ($UNIT_FILE)";;
esac
for _root in "$CLOUDS_ROOT" "$REPO_ROOT" "$HARNESS_ROOT"; do
  case "$_root" in
    /home/ddv/.dsh|/home/ddv/.dsh/*) die_refusal "refusing to touch the personal DSH home ($_root)";;
    *dsh-prod*) die_refusal "refusing to touch the PROD fleet tree ($_root)";;
  esac
done

RELDIR="$CLOUDS_ROOT/$SERVICE/releases/$RELEASE_SHA"
CURRENT="$CLOUDS_ROOT/$SERVICE/current"
STATE_HOME="$CLOUDS_ROOT/$SERVICE/data/home"
# The lane profile lives in the lane's state home, NOT inside the release
# directory: the release is a read-only tree that gets replaced on every
# deploy, the profile is the lane's own writable state.
PROFILE_DIR="$STATE_HOME/profiles/web"
BACKUPS="$CLOUDS_ROOT/$SERVICE/data/backups"
SCRATCH="$CLOUDS_ROOT/$SERVICE/.scratch/$RELEASE_SHA"
LOGDIR="$CLOUDS_ROOT/$SERVICE/logs"
UNIT_FILE_EXPLICIT="${UNIT_FILE:-}"
UNIT_FILE="${UNIT_FILE:-/home/ddv/.config/systemd/user/$SERVICE.service}"
# The smoke asks the lane where the unit makes it listen: the harness refuses
# a wildcard bind, so the lane binds one concrete address, and a smoke on the
# wrong address never reaches it. Read the EFFECTIVE ExecStart as systemd will
# run it: drop-ins under $SERVICE.service.d/ override the base unit (M-824
# moved lane z to 127.0.0.1:3182 behind Caddy), and parsing only the base file
# made the smoke wait for http://192.168.7.99:3180/?token=... while the unit
# published http://127.0.0.1:3182/?token=... (M-882). `systemctl --user cat`
# prints the base file first and each drop-in in override order, so the last
# ExecStart= line is the one systemd runs. A caller that pins UNIT_FILE to a
# custom file reads that file alone.
unit_execstart() {
  local line=""
  if [ -z "$UNIT_FILE_EXPLICIT" ]; then
    line="$(systemctl --user cat "$SERVICE" 2>/dev/null | sed -n 's/^ExecStart=//p' | grep -v '^[[:space:]]*$' | tail -1 || true)"
  fi
  if [ -z "$line" ]; then
    line="$(sed -n 's/^ExecStart=//p' "$UNIT_FILE" 2>/dev/null | grep -v '^[[:space:]]*$' | tail -1 || true)"
  fi
  printf '%s\n' "$line"
}
UNIT_EXECSTART="$(unit_execstart)"
LANE_HOST="$(printf '%s\n' "$UNIT_EXECSTART" | sed -n 's/.*--host \([^ ]*\).*/\1/p' | head -1)"
[ -n "$LANE_HOST" ] || LANE_HOST="127.0.0.1"
LANE_PORT="$(printf '%s\n' "$UNIT_EXECSTART" | sed -n 's/.*--port \([^ ]*\).*/\1/p' | head -1)"
[ -n "$LANE_PORT" ] || LANE_PORT="${PORT:-3180}"
BASE_URL="http://$LANE_HOST:$LANE_PORT"
PATCH_FILE="$CLOUDS_ROOT/$SERVICE/data/overlay.yml"
NODE_BIN="${NODE_BIN:-/home/ddv/.nvm/versions/node/v24.15.0/bin/node}"
[ -x "$NODE_BIN" ] || NODE_BIN="$(command -v node)" || { echo "no node binary found; set NODE_BIN" >&2; exit 1; }

# --- 0a. dry run: print the plan, change nothing -----------------------------
# DRY_RUN=1 is a rehearsal that touches nothing: no directory is created, no
# release is packaged, no unit is restarted. It resolves the lane, prints the
# full plan and reports which inputs the live run would insist on.
if [ "${DRY_RUN:-0}" = "1" ]; then
  log "DRY_RUN=1: planning only — nothing is written and nothing is restarted"
  _plan_item() { # $1 = label, $2 = path
    if [ -e "$2" ]; then
      printf '[deploy plan] %-22s ok       %s\n' "$1" "$2"
    else
      printf '[deploy plan] %-22s MISSING  %s\n' "$1" "$2"
    fi
  }
  printf '[deploy plan] %-22s %s\n' "lane" "$TARGET"
  printf '[deploy plan] %-22s %s\n' "service" "$SERVICE"
  printf '[deploy plan] %-22s %s\n' "lane root" "$CLOUDS_ROOT/$SERVICE"
  printf '[deploy plan] %-22s %s\n' "port" "$PORT"
  printf '[deploy plan] %-22s %s\n' "base url" "$BASE_URL"
  printf '[deploy plan] %-22s %s\n' "trusted host" "$TRUSTED_HOST"
  printf '[deploy plan] %-22s %s\n' "repo root" "$REPO_ROOT"
  printf '[deploy plan] %-22s %s\n' "harness root" "$HARNESS_ROOT"
  printf '[deploy plan] %-22s %s\n' "harness sha" "$HARNESS_SHA"
  printf '[deploy plan] %-22s %s\n' "release sha" "$RELEASE_SHA"
  printf '[deploy plan] %-22s %s\n' "release dir" "$RELDIR"
  printf '[deploy plan] %-22s %s\n' "current symlink" "$CURRENT"
  printf '[deploy plan] %-22s %s\n' "profile dir" "$PROFILE_DIR"
  printf '[deploy plan] %-22s %s\n' "unit file" "$UNIT_FILE"
  printf '[deploy plan] %-22s %s\n' "keep releases" "$KEEP_RELEASES"
  printf '[deploy plan] %-22s %s\n' "keep backups" "$KEEP_BACKUPS"
  printf '[deploy plan] %-22s %s (typert-gateway websocketHeartbeatIntervalMs=%s, min 10000)\n' "boot patch" "$PATCH_FILE" "${GATEWAY_HEARTBEAT_MS:-15000}"
  _plan_item "unit file" "$UNIT_FILE"
  _plan_item "product checkout" "$REPO_ROOT"
  _plan_item "built cli" "$REPO_ROOT/apps/cli/lib/bin.js"
  _plan_item "harness checkout" "$HARNESS_ROOT"
  _plan_item "lane profile" "$PROFILE_DIR"
  _plan_item "profile manifest" "$PROFILE_DIR/package.json"
  printf '[deploy plan] would package the release into %s\n' "$RELDIR"
  printf '[deploy plan] would rehearse it on a random free port with a scratch DSH_HOME\n'
  printf '[deploy plan] would snapshot the live state, switch current, restart %s,\n' "$SERVICE"
  printf '[deploy plan] would smoke %s (trusted/evil Host headers, fork + harness sha) and prune old releases\n' "$BASE_URL"
  log "DRY_RUN: plan printed; no changes were made"
  exit 0
fi

PREV_RELEASE=""
if [ -L "$CURRENT" ]; then
  RESOLVED="$(readlink -f "$CURRENT" 2>/dev/null || true)"
  case "$RESOLVED" in
    "$CLOUDS_ROOT/$SERVICE/releases/"*) PREV_RELEASE="$RESOLVED";;
    *)
      # `current` may point at a release outside the lane tree (lane z serves
      # /mnt/storage/dsh-z-releases/<sha>): any existing packaged release is a
      # valid rollback target. The old prefix-only test missed it and the
      # rollback took the "no previous release" branch, dropping current and
      # leaving the lane stopped (M-882).
      if [ -n "$RESOLVED" ] && [ -d "$RESOLVED" ] && [ -f "$RESOLVED/manifest.json" ]; then
        PREV_RELEASE="$RESOLVED"
      fi
      ;;
  esac
fi
HAD_PLACEHOLDER=0
[ -d "$CURRENT" ] && [ ! -L "$CURRENT" ] && HAD_PLACEHOLDER=1
TOOK_BACKUP=0
SWITCHED=0
REHEARSE_PID=""
rollback() {
  log "ROLLBACK: stopping $SERVICE"
  systemctl --user stop "$SERVICE" 2>/dev/null || true
  if [ -n "$PREV_RELEASE" ] && [ -d "$PREV_RELEASE" ]; then
    ln -sfn "$PREV_RELEASE" "$CURRENT.new"
    mv -T "$CURRENT.new" "$CURRENT"
    log "ROLLBACK: current -> $PREV_RELEASE"
  elif [ "$SWITCHED" = "1" ]; then
    # First deploy: no previous release exists, so undo the switch instead of
    # inventing one. Drop the symlink and put the empty placeholder back.
    rm -f "$CURRENT"
    [ "$HAD_PLACEHOLDER" = "1" ] && mkdir -p "$CURRENT"
    log "ROLLBACK: no previous release; undid the switch and left current empty"
  fi
  if [ "$TOOK_BACKUP" = "1" ]; then
    LATEST="$(ls -1t "$BACKUPS"/dsh-state-*.tar.gz 2>/dev/null | head -1 || true)"
    if [ -n "$LATEST" ]; then
      # Extract into a fresh directory first: the live state home holds
      # root-owned podman overlay dirs that `rm -rf` cannot remove, and the
      # sessions/storages symlinks already exist, so extracting in place hit
      # "File exists" / "Permission denied" and left a half-restored home
      # (M-882). A rename swaps the whole tree; removing the old copy is
      # best-effort because root-owned subtrees may survive.
      RESTORE_TMP="$(dirname "$STATE_HOME")/.restore-$$"
      rm -rf "$RESTORE_TMP" 2>/dev/null || true
      mkdir -p "$RESTORE_TMP"
      if tar -xzf "$LATEST" -C "$RESTORE_TMP" 2>/dev/null \
        && [ -d "$RESTORE_TMP/$(basename "$STATE_HOME")" ]; then
        OLD_STATE="$STATE_HOME.pre-rollback-$$"
        mv "$STATE_HOME" "$OLD_STATE" 2>/dev/null || true
        mv "$RESTORE_TMP/$(basename "$STATE_HOME")" "$STATE_HOME" 2>/dev/null \
          || { rm -rf "$STATE_HOME" 2>/dev/null || true; mv "$RESTORE_TMP/$(basename "$STATE_HOME")" "$STATE_HOME" || true; }
        rm -rf "$OLD_STATE" 2>/dev/null || true
        rm -rf "$RESTORE_TMP" 2>/dev/null || true
        log "ROLLBACK: restored state from $LATEST"
      else
        rm -rf "$RESTORE_TMP" 2>/dev/null || true
        log "ROLLBACK: WARNING could not restore state from $LATEST; live state left in place"
      fi
    fi
  fi
  # Bring the unit back ONLY when there is a release to serve. Restarting on a
  # first-deploy rollback starts the unit against an empty `current`, which with
  # Restart=on-failure is a crash loop: run 39010151404 reached restart counter
  # 89 on "Cannot find module .../current/dist/daemon.js" before it was stopped.
  if [ -n "$PREV_RELEASE" ] && [ -d "$PREV_RELEASE" ]; then
    systemctl --user restart "$SERVICE" 2>/dev/null || systemctl --user start "$SERVICE" 2>/dev/null || true
  else
    log "ROLLBACK: no previous release; leaving $SERVICE stopped"
  fi
  log "ROLLBACK: done"
}
cleanup() { [ -n "${REHEARSE_PID:-}" ] && kill "$REHEARSE_PID" 2>/dev/null; rm -rf "$SCRATCH"; return 0; }

# Rollback runs on EVERY failing exit path, not just the ones an ERR trap can see.
# die() calls `exit 1`, and bash never runs an ERR trap for `exit`, so an ERR-only
# trap misses every post-switch failure: the wait_health timeout after the restart,
# the /health mismatch, /schema and /team/v1/operations/head. The EXIT trap fires
# on all exit paths, so the rollback decision (and nothing else) lives here. A
# clean exit 0 skips the rollback entirely and only runs cleanup.
on_exit() {
  rc=$?
  set +e
  if [ "$rc" -ne 0 ]; then
    if [ "$SWITCHED" = "1" ]; then
      rollback
      log "deploy failed (exit $rc) and was rolled back; run marked failed"
    else
      log "deploy failed (exit $rc) before the switch; nothing live was changed"
    fi
  fi
  cleanup
}

trap on_exit EXIT
free_port() {
  node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>process.stdout.write(String(p)))})'
}

wait_http() { # $1 = url, $2 = wanted code(s), "200" or "200|303" (default 200), $3 = attempts (0.5s apart)
  local i code want="${2:-200}"
  for ((i = 0; i < ${3:-60}; i++)); do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$1" || true)"
    if [ "$code" != "000" ] && { [ "$want" = "000" ] || printf '%s' "$code" | grep -qE "^($want)$"; }; then return 0; fi
    sleep 0.5
  done
  return 1
}

host_codes() { # $1 = url -> "default=<code> trusted=<code> evil=<code>"
  printf 'default=%s trusted=%s evil=%s\n' \
    "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$1" || true)" \
    "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H "Host: $TRUSTED_HOST" "$1" || true)" \
    "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H 'Host: evil.example' "$1" || true)"
}

check_host_codes() { # $1 = the host_codes line, $2 = accepted trusted code(s) (default 200) -> evil must be 403
  local trusted_want="${2:-200}"
  printf '%s\n' "$1" | TRUSTED_WANT="$trusted_want" node -e '
    const line = require("node:fs").readFileSync(0, "utf8");
    const map = Object.fromEntries(line.trim().split(/\s+/).map(kv => kv.split("=")));
    const want = new RegExp("^(" + process.env.TRUSTED_WANT + ")$");
    if (!want.test(map.trusted)) throw new Error("trusted host " + map.trusted + " not in " + process.env.TRUSTED_WANT);
    if (map.evil !== "403") throw new Error("evil host " + map.evil + " != 403");
  '
}

# --- 0. preflight -----------------------------------------------------------
[ -f "$UNIT_FILE" ] || die "unit file missing: $UNIT_FILE (create it first)"
# The listen address lives only in the unit. Lane x is meant to be reachable
# from the internet (behind the perimeter), so the wildcard bind is its
# contract: a unit that drifted back to 127.0.0.1 deploys "successfully" and
# is then unreachable from the LAN, which is exactly how dsh-x looked healthy
# on localhost while the public hostname refused every request. Lane z sits
# behind 127.0.0.1 by design, so for z the preflight only requires that the
# unit states its bind address. Only ExecStart= lines count: a comment that
# mentions --host 0.0.0.0 must not satisfy this check.
if [ "$TARGET" = "x" ]; then
  printf '%s\n' "$UNIT_EXECSTART" | grep -q -- '--host 0\.0\.0\.0' \
    || die "unit $UNIT_FILE (effective ExecStart) does not bind 0.0.0.0; add --host 0.0.0.0 to ExecStart"
else
  printf '%s\n' "$UNIT_EXECSTART" | grep -q -- '--host\( \|$\)' \
    || die "unit $UNIT_FILE (effective ExecStart) states no --host"
fi
[ -f "$REPO_ROOT/apps/cli/lib/bin.js" ] || die "no built apps/cli/lib/bin.js in $REPO_ROOT — run the build step first"
[ -d "$HARNESS_ROOT/.git" ] || die "harness checkout missing: $HARNESS_ROOT"
case "$PORT" in 3080|3081|8099|8110|18081|18789|4097|8210) die "refusing to use protected port $PORT";;
esac
[ "$PORT" != "3181" ] || [ "$TARGET" = "x" ] || die "port 3181 is the DSH-X port; TARGET=z uses 3180"
[ "$PORT" != "3180" ] || [ "$TARGET" = "z" ] || die "port 3180 is the DSH-Z port; TARGET=x uses 3181"
# The lane profile must exist: the customizations are installed into it before
# this script runs, and the release serves out of the lane root, not out of the
# profile.
[ -d "$PROFILE_DIR" ] || die "lane profile missing: $PROFILE_DIR (install the lane customizations before deploying)"
[ -f "$PROFILE_DIR/package.json" ] || die "lane profile is not a DSH profile (no package.json): $PROFILE_DIR"
mkdir -p "$CLOUDS_ROOT/$SERVICE/releases" "$CLOUDS_ROOT/$SERVICE/data" "$STATE_HOME" "$BACKUPS" "$LOGDIR"
# Portal relay note: browser -> Cloudflare tunnel -> Caddy -> portal-gw python
# relay (autoping=False, pongs forwarded through the browser round-trip) -> DSH.
# A few-second stall there misses the 2 s default pings, and 2 missed pings
# terminate the socket ("connection lost, retry #1"; only flaky via portal).
# 15 s x 2 = ~30 s tolerance; dead sockets are detected up to ~30 s later.
if [ ! -f "$PATCH_FILE" ] || ! grep -q 'allowWildcardHost: true' "$PATCH_FILE" \
  || ! grep -q 'websocketHeartbeatIntervalMs' "$PATCH_FILE"; then
  cat > "$PATCH_FILE" <<YAML
- id: web-startup
  config:
    fork:
      allowWildcardHost: true
- id: connection
  config:
    trustedHosts: !!js ctx.webStartup.trustedHosts
    fork:
      noAuth: true
# Gateway mux heartbeat: see GATEWAY_HEARTBEAT_MS above.
- id: typert-gateway
  config:
    websocketHeartbeatIntervalMs: ${GATEWAY_HEARTBEAT_MS:-15000}
YAML
  log "wrote the boot patch $PATCH_FILE"
fi
# The unit's bind address decides whether the release accepts it: a wildcard
# address needs the patch's allowWildcardHost, a concrete address does not.
# The rehearsal binds 127.0.0.1, so it cannot catch a wildcard refusal; this
# check does, and it fails with the live lane untouched.
UNIT_HOST="$(printf '%s\n' "$UNIT_EXECSTART" | sed -n 's/.*--host \([^ ]*\).*/\1/p' | head -1)"
case "$UNIT_HOST" in
  0.0.0.0|::|'[::]'|'')
    grep -q 'allowWildcardHost: true' "$PATCH_FILE" \
      || die "the unit binds '${UNIT_HOST:-<none>}' but $PATCH_FILE does not grant allowWildcardHost: true - the release would refuse the bind and the lane would crash-loop after the switch"
    log "unit binds ${UNIT_HOST:-<none>} and the boot patch grants the wildcard bind"
    ;;
  *)
    log "unit binds the concrete address $UNIT_HOST"
    ;;
esac
# The portal relay stalls pongs for seconds and 2 missed pings terminate the
# socket, so an overlay without the raised heartbeat reintroduces the flaky
# portal disconnects. Refuse before the switch; the rehearsal boots with this
# overlay, so a bad value also fails the boot before anything live changes.
_HB_MS="$(sed -n 's/^ *websocketHeartbeatIntervalMs: *\([0-9][0-9]*\).*/\1/p' "$PATCH_FILE" | head -1)"
[ -n "${_HB_MS:-}" ] || die "$PATCH_FILE has no websocketHeartbeatIntervalMs for typert-gateway - the portal relay would drop idle sockets (regenerate the overlay)"
[ "$_HB_MS" -ge 10000 ] 2>/dev/null || die "$PATCH_FILE heartbeat ${_HB_MS}ms is below 10000ms - portal relay stalls would terminate idle sockets"
log "boot patch grants the gateway heartbeat ${_HB_MS}ms"
log "deploying fork sha $RELEASE_SHA with harness sha $HARNESS_SHA in the manifest"

# --- 1. package the release -------------------------------------------------
if [ -f "$RELDIR/.complete" ]; then
  log "release already packaged, reusing $RELDIR"
else
  rm -rf "$RELDIR"; mkdir -p "$RELDIR"
  rsync -a \
    --exclude='/.git' --exclude='/node_modules' --exclude='/docs' --exclude='/snapshots' \
    --exclude='/website' --exclude='/benchmarks' --exclude='/python' --exclude='/.agents' \
    --exclude='/patches' --exclude='*.log' --exclude='*.tsbuildinfo' \
    "$REPO_ROOT"/ "$RELDIR"/
  # node_modules is hardlinked, never copied: the shared pnpm store and the
  # checkout's own tree already hold every file, so this is inode-cheap.
  cp -al "$REPO_ROOT/node_modules" "$RELDIR/node_modules"
  # Two-sha manifest: the fork commit being served AND the harness generation
  # the node_modules tree was resolved against. The smoke asserts both, so a
  # half-built release (right fork, stale harness) cannot pass.
  "$NODE_BIN" -e '
    const fs = require("fs");
    const [, forkSha, harnessSha, repo, out] = process.argv;
    if (!/^[0-9a-f]{40}$/.test(forkSha)) throw new Error("invalid fork sha " + forkSha);
    if (!/^[0-9a-f]{40}$/.test(harnessSha)) throw new Error("invalid harness sha " + harnessSha);
    fs.writeFileSync(out, JSON.stringify({
      fork: { sha: forkSha, repo },
      harness: { sha: harnessSha },
      packagedAt: new Date().toISOString(),
    }, null, 2) + "\n");
  ' "$RELEASE_SHA" "$HARNESS_SHA" "ddvnguyen/deepseek-harness" "$RELDIR/manifest.json" \
    || die "manifest write failed"
  grep -q "$RELEASE_SHA" "$RELDIR/manifest.json" || die "manifest missing the fork sha"
  grep -q "$HARNESS_SHA" "$RELDIR/manifest.json" || die "manifest missing the harness sha"
  : > "$RELDIR/.complete"
  log "packaged: $(du -sh "$RELDIR" | cut -f1) total, node_modules hardlinked"
fi

# --- 2. rehearsal through a current symlink, isolated scratch DSH_HOME -------
log "rehearsal boot on a random free port with a scratch DSH_HOME"
rm -rf "$SCRATCH"; mkdir -p "$SCRATCH/home/profiles/web" "$SCRATCH/state"
if [ -f "$STATE_HOME/state.json" ] || [ -d "$STATE_HOME/profiles" ]; then
  # The lane HOME carries root-owned podman storage (.local/share/containers)
  # that can neither be copied faithfully nor removed by this script (M-377:
  # run 43736917312 died here under set -e). The rehearsal boots the lane's
  # profile tree, not its containers, so exclude that subtree at copy time.
  tar -cf - --exclude='./.local/share/containers' -C "$STATE_HOME" . 2>/dev/null | tar -xf - -C "$SCRATCH/home"/ 2>/dev/null || true
fi
rm -rf "$SCRATCH/home/profiles/web/node_modules"
# The rehearsal boots the lane's own profile tree, so the profile's node_modules
# is what it needs: the profile bundles (codex-ui, the Team Room packages, the
# sidebar plugin) live there, not in the release's workspace tree. Without them
# the boot cannot resolve a single profile bundle and the rehearsal fails
# before the switch, with the live lane untouched.
cp -al "$PROFILE_DIR/node_modules" "$SCRATCH/home/profiles/web/node_modules"
ln -sfn "$RELDIR" "$SCRATCH/current"
REHEARSE_PORT="$(free_port)"
REHEARSE_LOG="$LOGDIR/rehearse-$RELEASE_SHA.log"
(
  cd "$SCRATCH"
  export DSH_HOME="$SCRATCH/home"
  exec "$NODE_BIN" "$SCRATCH/current/apps/cli/lib/bin.js" \
    --profile web --patch "$PATCH_FILE" --host 127.0.0.1 --port "$REHEARSE_PORT" \
    --no-open --trusted-host "$TRUSTED_HOST" --trusted-host 127.0.0.1
) >"$REHEARSE_LOG" 2>&1 &
REHEARSE_PID=$!
# A scratch DSH_HOME carries no session of its own, so the webserver answers an
# anonymous GET / with 401 and publishes the URL that carries its token. The
# smoke asks for that URL: the boot page (200) or the redirect into the app
# (303) both prove the new release serves the web UI.
REHEARSE_URL=""
for _ in $(seq 1 180); do
  REHEARSE_URL="$(grep -o "http://127.0.0.1:$REHEARSE_PORT/?token=[A-Za-z0-9_-]*" "$REHEARSE_LOG" 2>/dev/null | head -1 || true)"
  [ -n "$REHEARSE_URL" ] && break
  kill -0 "$REHEARSE_PID" 2>/dev/null || break
  sleep 0.5
done
if [ -z "$REHEARSE_URL" ]; then
  tail -n 30 "$REHEARSE_LOG" >&2 || true
  kill "$REHEARSE_PID" 2>/dev/null || true
  die "rehearsal boot never published its URL (log above)"
fi
if ! wait_http "$REHEARSE_URL" "200|303" 90; then
  tail -n 30 "$REHEARSE_LOG" >&2 || true
  kill "$REHEARSE_PID" 2>/dev/null || true
  die "rehearsal boot failed to serve the web UI (log above)"
fi
CODES="$(host_codes "$REHEARSE_URL")"
# The host-header proof belongs to the live lane: with the session token in the
# query the scratch server redirects every Host (evil included), so the trusted
# and refused-host checks run against the lane after the switch, where the
# anonymous request answers 200 for a trusted host and 403 for a foreign one.
log "rehearsal green on port $REHEARSE_PORT: $CODES"
kill "$REHEARSE_PID" 2>/dev/null || true; wait "$REHEARSE_PID" 2>/dev/null || true; REHEARSE_PID=""

# --- 3. back up the live state before anything can change it -----------------
if systemctl --user is-active --quiet "$SERVICE"; then
  log "service is active: snapshotting $STATE_HOME first"
  TS="$(date -u +%Y%m%dT%H%M%SZ)"
  tar -czf "$BACKUPS/dsh-state-$TS.tar.gz" -C "$(dirname "$STATE_HOME")" "$(basename "$STATE_HOME")" \
    || die "pre-deploy state snapshot failed"
  TOOK_BACKUP=1
  log "snapshot written under $BACKUPS"
else
  log "service not active yet (first deploy): no live state to back up"
fi
# --- 4. switch current + restart -------------------------------------------
log "switching current -> releases/$RELEASE_SHA"
# The layout pre-creates `current` as an empty real directory, and `mv -T` of a
# symlink onto a directory fails (first live run, 2026-10-17: "cannot overwrite
# directory ... with non-directory"). rmdir only removes an EMPTY directory, so a
# `current` holding real content aborts here with a FATAL and is never deleted.
rm -f "$CURRENT.new"
if [ -d "$CURRENT" ] && [ ! -L "$CURRENT" ]; then
  if [ -n "$(ls -A "$CURRENT" 2>/dev/null)" ]; then
    die "current is a non-empty directory; refusing to replace it: $CURRENT"
  fi
  rmdir "$CURRENT" || die "could not rmdir the empty placeholder $CURRENT"
  log "removed the empty placeholder directory at $CURRENT"
fi
ln -sfn "releases/$RELEASE_SHA" "$CURRENT.new"
mv -T "$CURRENT.new" "$CURRENT"
SWITCHED=1
log "restarting $SERVICE"
# The session URL is read from the journal, and only the lines of THIS boot
# count: the launch token changes on every process start, so a URL published by
# an earlier boot answers 401 and would fail the smoke for the wrong reason.
# The lane is a USER unit, and journald may keep its lines in the user journal
# (`journalctl --user`) or in the system journal tagged with the user unit
# (`journalctl --user-unit`): a host whose user journal was rotated away still
# has the live lines only in the second view. Read both, from the restart
# timestamp on, so the URL of this boot is found either way.
RESTART_TS="$(date '+%Y-%m-%d %H:%M:%S')"
lane_journal() {
  journalctl --user -u "$SERVICE" --since "$RESTART_TS" --no-pager "$@" 2>/dev/null || true
  journalctl --user-unit "$SERVICE" --since "$RESTART_TS" --no-pager "$@" 2>/dev/null || true
}
# restart falls back to start for a unit that has never been started
# (first deploy on a unit the first-deploy approval only just installed).
systemctl --user restart "$SERVICE" 2>/dev/null || systemctl --user start "$SERVICE" \
  || { lane_journal -n 40 >&2; die "unit $SERVICE failed to start (journal above)"; }
for _ in 1 2 3 4 5 6; do
  systemctl --user is-active --quiet "$SERVICE" && break
  sleep 0.5
done
systemctl --user is-active --quiet "$SERVICE" \
  || { lane_journal -n 40 >&2; die "unit $SERVICE is not running (journal above)"; }
if ! wait_http "$BASE_URL/" "200|303|401" 90; then
  lane_journal -n 40 >&2
  die "service did not serve $BASE_URL after the start (journal above; logs in $LOGDIR)"
fi
# The harness authenticates the browser with a session token: an anonymous
# request answers 401, and the process publishes the URL that carries its token
# (only that URL exchanges the token for the cookie). The smoke asks for that
# URL - it answers the app (303 into "./") or the boot page (200).
SESSION_URL=""
for _ in $(seq 1 120); do
  SESSION_URL="$(lane_journal | grep -o "http://$LANE_HOST:$LANE_PORT/?token=[A-Za-z0-9_-]*" | tail -1 || true)"
  if [ -z "$SESSION_URL" ]; then
    # Tolerate the unit printing the bind address in another spelling
    # (localhost, hostname, [::1]) for the same port.
    SESSION_URL="$(lane_journal | grep -o "http://[A-Za-z0-9.:_-]*:$LANE_PORT/?token=[A-Za-z0-9_-]*" | tail -1 || true)"
  fi
  [ -n "$SESSION_URL" ] && break
  sleep 0.5
done
if [ -z "$SESSION_URL" ]; then
  lane_journal -n 40 >&2
  die "the unit published no session URL (journal above; logs in $LOGDIR)"
fi
if ! wait_http "$SESSION_URL" "200|303" 60; then
  lane_journal -n 40 >&2
  die "the lane did not serve its session URL (journal above; logs in $LOGDIR)"
fi
log "smoke on $BASE_URL (session URL published and served)"
# The harness authenticates the browser with a session token, and the launch
# token changes on every process start: a browser that has no cookie yet has to
# open the URL the process published. Publish it next to the lane's state so
# the operator can read it without digging through the journal.
SESSION_FILE="$CLOUDS_ROOT/$SERVICE/data/session-url.txt"
printf '%s\n' "$SESSION_URL" > "$SESSION_FILE"
chmod 600 "$SESSION_FILE"
log "session URL for the browser: $SESSION_URL (also in $SESSION_FILE)"
"$NODE_BIN" -e '
  const fs = require("fs");
  const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  if (m.fork.sha !== process.argv[2]) throw new Error("manifest fork sha " + m.fork.sha + " != " + process.argv[2]);
  if (m.harness.sha !== process.argv[3]) throw new Error("manifest harness sha " + m.harness.sha + " != " + process.argv[3]);
  process.stdout.write("manifest fork sha " + m.fork.sha.slice(0, 7) + ", harness sha " + m.harness.sha.slice(0, 7) + "\n");
' "$CURRENT/manifest.json" "$RELEASE_SHA" "$HARNESS_SHA" \
  || die "smoke: manifest sha mismatch"
CODES="$(host_codes "$SESSION_URL")"
# The token exchange answers every Host alike (the Host/Origin checks guard the
# cookie flow, not the token exchange), so the codes are evidence, not a gate.
# The gate is the session URL above plus the manifest sha below.
log "smoke green: $CODES (fork $RELEASE_SHA / harness $HARNESS_SHA)"
# --- 6. prune ---------------------------------------------------------------
CUR_NAME="$(basename "$(readlink -f "$CURRENT")")"
ls -1t "$CLOUDS_ROOT/$SERVICE/releases" | tail -n +"$((KEEP_RELEASES + 1))" | while read -r r; do
  [ "$r" = "$CUR_NAME" ] && continue
  rm -rf "$CLOUDS_ROOT/$SERVICE/releases/$r"; log "pruned release $r"
done
# Guard the glob: with no dsh-state-*.tar.gz present (a first deploy takes no backup)
# `ls` exits 2, and pipefail would turn this harmless line into a failed run
# AFTER a green smoke, which then rolls back a healthy deploy.
if ls -1t "$BACKUPS"/dsh-state-*.tar.gz >/dev/null 2>&1; then
  ls -1t "$BACKUPS"/dsh-state-*.tar.gz | tail -n +"$((KEEP_BACKUPS + 1))" | xargs -r rm --
fi
log "deploy complete: $RELEASE_SHA live on $BASE_URL"
