#!/system/bin/sh
# sb-edit control script for Android Root (box4 / KernelSU / Magisk / APatch)
# Non-module companion service, independent PID, listens on 127.0.0.1:9099

BOX_ROOT="/data/adb/box"
BIN="${BOX_ROOT}/bin/sb-edit"
STATE_DIR="${BOX_ROOT}/sbedit"
WORK_DIR="${BOX_ROOT}/sing-box"
PID_FILE="${STATE_DIR}/sb-edit.pid"
LOG_FILE="${STATE_DIR}/sb-edit.log"
BOOT_SCRIPT="/data/adb/service.d/99-sb-edit.sh"
HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-9099}"

[ -f "${STATE_DIR}/edit.conf" ] && . "${STATE_DIR}/edit.conf"

is_running() {
  if [ -f "$PID_FILE" ]; then
    PID="$(cat "$PID_FILE" 2>/dev/null)"
    if [ -n "$PID" ] && [ -d "/proc/$PID" ]; then
      case "$(tr '\0' ' ' < "/proc/$PID/cmdline" 2>/dev/null)" in
        *sb-edit*) return 0 ;;
      esac
    fi
  fi
  return 1
}

sync_staged_bin() {
  if [ -f "${STATE_DIR}/sb-edit" ]; then
    if [ ! -f "$BIN" ] || ! cmp -s "${STATE_DIR}/sb-edit" "$BIN" 2>/dev/null; then
      mkdir -p "$(dirname "$BIN")"
      cp -f "${STATE_DIR}/sb-edit" "$BIN" 2>/dev/null && rm -f "${STATE_DIR}/sb-edit" 2>/dev/null || true
      chmod 0755 "$BIN" 2>/dev/null || true
    else
      rm -f "${STATE_DIR}/sb-edit" 2>/dev/null || true
    fi
  fi
}

do_start() {
  mkdir -p "$STATE_DIR"
  sync_staged_bin
  [ -f "$BIN" ] && [ ! -x "$BIN" ] && chmod 0755 "$BIN" 2>/dev/null || true
  if [ ! -x "$BIN" ]; then
    echo "[sb-edit] ERROR: binary not found or not executable: $BIN"
    exit 1
  fi
  if is_running; then
    echo "[sb-edit] already running (PID $(cat "$PID_FILE")) at http://${HOST}:${PORT}"
    exit 0
  fi
  if command -v nohup >/dev/null 2>&1; then
    nohup "$BIN" --dir "$WORK_DIR" --box-root "$BOX_ROOT" --host "$HOST" --port "$PORT" > "$LOG_FILE" 2>&1 < /dev/null &
  else
    "$BIN" --dir "$WORK_DIR" --box-root "$BOX_ROOT" --host "$HOST" --port "$PORT" > "$LOG_FILE" 2>&1 < /dev/null &
  fi
  PID=$!
  echo "$PID" > "$PID_FILE"
  sleep 1
  if is_running; then
    echo "[sb-edit] started (PID $PID) -> http://${HOST}:${PORT}"
  else
    echo "[sb-edit] failed to start, check $LOG_FILE"
    cat "$LOG_FILE" 2>/dev/null
    exit 1
  fi
}

do_stop() {
  if is_running; then
    PID="$(cat "$PID_FILE")"
    kill "$PID" 2>/dev/null
    sleep 1
    if [ -d "/proc/$PID" ]; then
      kill -9 "$PID" 2>/dev/null
    fi
    rm -f "$PID_FILE"
    echo "[sb-edit] stopped (PID $PID)"
  else
    rm -f "$PID_FILE"
    echo "[sb-edit] not running"
  fi
}

do_status() {
  if is_running; then
    echo "[sb-edit] running (PID $(cat "$PID_FILE")) -> http://${HOST}:${PORT}"
  else
    echo "[sb-edit] stopped"
    exit 1
  fi
}

do_enable_boot() {
  mkdir -p /data/adb/service.d
  cat > "$BOOT_SCRIPT" << 'EOF'
#!/system/bin/sh
until [ "$(getprop sys.boot_completed)" = "1" ]; do
  sleep 2
done
sleep 3
if [ -x /data/adb/box/sbedit/ctl.sh ]; then
  sh /data/adb/box/sbedit/ctl.sh start
fi
EOF
  chmod 0755 "$BOOT_SCRIPT"
  echo "[sb-edit] boot autostart enabled: $BOOT_SCRIPT"
}

do_disable_boot() {
  rm -f "$BOOT_SCRIPT"
  echo "[sb-edit] boot autostart disabled"
}

do_uninstall() {
  do_stop
  do_disable_boot
  rm -f "$BIN"
  rm -rf "$STATE_DIR"
  echo "[sb-edit] uninstalled cleanly (sing-box configs untouched)"
}

case "$1" in
  start)        do_start ;;
  stop)         do_stop ;;
  restart)      do_stop; sync_staged_bin; sleep 1; do_start ;;
  status)       do_status ;;
  enable-boot)  do_enable_boot ;;
  disable-boot) do_disable_boot ;;
  uninstall)    do_uninstall ;;
  *)
    echo "Usage: sh $0 {start|stop|restart|status|enable-boot|disable-boot|uninstall}"
    exit 1
    ;;
esac
