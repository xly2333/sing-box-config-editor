#!/system/bin/sh
# Root companion for box4. Never source the ownership manifest or delete a tree.
umask 077
fail() { echo "[sb-edit] $*" >&2; exit 1; }
physical() { (CDPATH= cd -P "$1" && pwd -P); }
filename() {
  parent=$(physical "$(dirname "$1")") || return 1
  printf '%s/%s\n' "$parent" "$(basename "$1")"
}
same_file() {
  [ "$1" = "$2" ] || { [ -e "$1" ] && [ -e "$2" ] && [ "$1" -ef "$2" ]; }
}
safe_path() {
  case "$1" in
    *'
'*|*/..|*/.|/|*/|*'|'*) return 1 ;;
    /*) return 0 ;;
    *) return 1 ;;
  esac
}

SELF=$(physical "$(dirname "$0")") || exit 1
if [ -z "$BOX_ROOT" ]; then
  case "$SELF" in
    */sbedit) BOX_ROOT=$(dirname "$SELF") ;;
    *) BOX_ROOT=/data/adb/box ;;
  esac
fi
mkdir -p "$BOX_ROOT" || exit 1
BOX_ROOT=$(physical "$BOX_ROOT") || exit 1
STATE_DIR=${STATE_DIR:-"$BOX_ROOT/sbedit"}
mkdir -p "$STATE_DIR" || exit 1
STATE_DIR=$(physical "$STATE_DIR") || exit 1
if [ -f "$STATE_DIR/edit.conf" ]; then . "$STATE_DIR/edit.conf" || exit 1; fi
BOX_ROOT=$(physical "$BOX_ROOT") || exit 1
STATE_DIR=$(physical "$STATE_DIR") || exit 1
BIN=${BIN:-"$BOX_ROOT/bin/sb-edit"}
WORK_DIR=${WORK_DIR:-"$BOX_ROOT/sing-box"}
PID_FILE=${PID_FILE:-"$STATE_DIR/sb-edit.pid"}
LOG_FILE=${LOG_FILE:-"$STATE_DIR/sb-edit.log"}
BOOT_SCRIPT=${BOOT_SCRIPT:-/data/adb/service.d/99-sb-edit.sh}
HOST=${HOST:-127.0.0.1}
PORT=${PORT:-9099}
CTL="$STATE_DIR/ctl.sh"
STAGED="$STATE_DIR/sb-edit"
MANIFEST="$STATE_DIR/.sb-edit.owned"
LOCK="$STATE_DIR/.sb-edit.lock"
STAMP="$PID_FILE.start"
for path in "$BOX_ROOT" "$STATE_DIR" "$BIN" "$WORK_DIR" "$PID_FILE" "$LOG_FILE" "$BOOT_SCRIPT"; do
  safe_path "$path" || fail "路径无效"
done
mkdir "$LOCK" 2>/dev/null || fail "另一个管理操作进行中，请检查锁目录"
BIN_TMP= CTL_TMP= BOOT_TMP= BIN_OLD= CTL_OLD= BOOT_OLD=
cleanup() {
  for tmp in "$BIN_TMP" "$CTL_TMP" "$BOOT_TMP" "$BIN_OLD" "$CTL_OLD" "$BOOT_OLD"; do
    if [ -n "$tmp" ]; then rm -f "$tmp"; fi
  done
  rm -f "$LOCK/list" "$LOCK/previous" "$LOCK/pid" "$LOCK/start"
  rmdir "$LOCK"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
[ ! -L "$MANIFEST" ] || fail "清单不能是符号链接"
if [ -e "$MANIFEST" ]; then
  [ "$(head -n 1 "$MANIFEST")" = "sb-edit-v1" ] || fail "归属清单无效"
fi

# Store only known roles and absolute paths. A changed or unrelated file is never
# inferred to be owned from its name. The log is mutable, so track its inode.
fingerprint() {
  [ -f "$2" ] && [ ! -L "$2" ] || return 1
  if [ "$1" = log ]; then stat -c '%d:%i' "$2"; else cksum < "$2"; fi
}
owned() {
  [ -f "$MANIFEST" ] || return 1
  sum=$(fingerprint "$1" "$2") || return 1
  grep -F -x -q "$1|$2|$sum" "$MANIFEST"
}
record() {
  sum=$(fingerprint "$1" "$2") || return 1
  if [ -f "$MANIFEST" ]; then
    grep -v "^$1|" "$MANIFEST" > "$LOCK/list" || return 1
  else
    echo sb-edit-v1 > "$LOCK/list" || return 1
  fi
  printf '%s|%s|%s\n' "$1" "$2" "$sum" >> "$LOCK/list" && mv -f "$LOCK/list" "$MANIFEST"
}
remove_owned() {
  if owned "$1" "$2"; then rm -f "$2" || return 1; fi
  return 0
}

birth() {
  # /proc field 22 after removing pid and the parenthesized comm field.
  sed -n 's/^.*) //; /^Z /d; p' "/proc/$1/stat" 2>/dev/null | cut -d ' ' -f 20
}
identity() {
  case "$1" in ''|*[!0-9]*|0|1) return 1 ;; esac
  [ -n "$2" ] && [ "$(birth "$1")" = "$2" ] || return 1
  exe=$(readlink "/proc/$1/exe" 2>/dev/null) || return 1
  same_file "$exe" "$BIN" || return 1
  args=$(tr '\000' '\n' < "/proc/$1/cmdline" 2>/dev/null | sed -n '2,5p')
  [ "$args" = "$(printf '%s\n' --dir "$WORK_DIR" --box-root "$BOX_ROOT")" ]
}
running() {
  [ -f "$PID_FILE" ] && [ ! -L "$PID_FILE" ] || return 1
  PID=$(cat "$PID_FILE") || return 1
  case "$PID" in ''|*[!0-9]*|0|1) return 1 ;; esac
  START=$(birth "$PID")
  if [ -f "$STAMP" ]; then
    [ "$(cat "$STAMP")" = "$PID $START" ] || return 1
  fi
  identity "$PID" "$START"
}
stop_pid() {
  identity "$1" "$2" || return 1
  kill "$1" || return 1
  n=0
  while [ "$(birth "$1")" = "$2" ]; do
    n=$((n+1))
    if [ "$n" = 4 ]; then identity "$1" "$2" && kill -9 "$1" || return 1; fi
    [ "$n" -lt 8 ] || return 1
    sleep 1
  done
}
stop() {
  if running; then
    stop_pid "$PID" "$START" || return 1
    rm -f "$PID_FILE" "$STAMP" || return 1
  elif [ -e "$PID_FILE" ] || [ -e "$STAMP" ]; then
    case "$PID" in ''|*[!0-9]*|0|1) return 1 ;; esac
    # Only clean a stale PID pair produced by this controller.
    [ -f "$STAMP" ] && [ -f "$PID_FILE" ] || return 1
    grep -Eq "^$PID [0-9]+$" "$STAMP" && [ ! -d "/proc/$PID" ] || return 1
    rm -f "$PID_FILE" "$STAMP" || return 1
  fi
}
launch() {
  [ -x "$BIN" ] && [ ! -L "$LOG_FILE" ] && [ ! -e "$PID_FILE" ] && [ ! -e "$STAMP" ] || return 1
  if [ ! -e "$LOG_FILE" ]; then
    : > "$LOG_FILE" && record log "$LOG_FILE" || return 1
  fi
  [ -f "$LOG_FILE" ] || return 1
  if command -v nohup >/dev/null 2>&1; then
    nohup "$BIN" --dir "$WORK_DIR" --box-root "$BOX_ROOT" --host "$HOST" --port "$PORT" >> "$LOG_FILE" 2>&1 < /dev/null &
  else
    "$BIN" --dir "$WORK_DIR" --box-root "$BOX_ROOT" --host "$HOST" --port "$PORT" >> "$LOG_FILE" 2>&1 < /dev/null &
  fi
  pid=$!
  started=$(birth "$pid")
  sleep 1
  identity "$pid" "$started" || return 1
  if printf '%s\n' "$pid" > "$LOCK/pid" && printf '%s %s\n' "$pid" "$started" > "$LOCK/start" &&
     mv -f "$LOCK/start" "$STAMP" && mv -f "$LOCK/pid" "$PID_FILE"; then
    return 0
  fi
  stop_pid "$pid" "$started"
  rm -f "$STAMP"
  return 1
}

literal() {
  printf "'"
  printf '%s' "$1" | sed "s/'/'\\\\''/g"
  printf "'"
}
emit_boot() {
  echo '#!/system/bin/sh'
  echo 'until [ "$(getprop sys.boot_completed)" = 1 ]; do sleep 2; done'
  echo 'sleep 3'
  printf 'export BOX_ROOT='; literal "$BOX_ROOT"; echo
  printf 'export STATE_DIR='; literal "$STATE_DIR"; echo
  printf 'export BIN='; literal "$BIN"; echo
  printf 'export WORK_DIR='; literal "$WORK_DIR"; echo
  printf 'export BOOT_SCRIPT='; literal "$BOOT_SCRIPT"; echo
  printf 'export LOG_FILE='; literal "$LOG_FILE"; echo
  printf 'export PID_FILE='; literal "$PID_FILE"; echo
  printf 'export HOST='; literal "$HOST"; echo
  printf 'export PORT='; literal "$PORT"; echo
  printf 'exec sh '; literal "$CTL"; echo ' start'
}
prepare_boot() {
  mkdir -p "$(dirname "$BOOT_SCRIPT")" || return 1
  if [ -e "$BOOT_SCRIPT" ] && ! owned boot "$BOOT_SCRIPT"; then
    # Recognize the previous controller's exact boot command for migration.
    grep -Fxq "  sh \"$CTL\" start" "$BOOT_SCRIPT" || return 1
  fi
  BOOT_TMP=$(mktemp "$BOOT_SCRIPT.new.XXXXXX") || return 1
  emit_boot > "$BOOT_TMP" && sh -n "$BOOT_TMP" && chmod 0755 "$BOOT_TMP"
}

# These paths are the only ones which can participate in an upgrade. Prepare
# sibling files before stopping the old process to keep each rename atomic.
save_old() {
  if [ -f "$1" ]; then
    old=$(mktemp "$1.old.XXXXXX") || return 1
    cp -p "$1" "$old" || { rm -f "$old"; return 1; }
    printf '%s\n' "$old"
  fi
}
restore() {
  if [ -n "$1" ]; then mv -f "$1" "$2"; else rm -f "$2"; fi
}
# Consume only an exact copy of the staged update we actually installed. A
# package in another directory, a changed file, or an alias of BIN must survive.
consume_staged() {
  if [ "$bin_changed" = 1 ] && [ -f "$STAGED" ] && ! same_file "$STAGED" "$BIN" &&
     same_file "$src" "$STAGED" && cmp -s "$STAGED" "$BIN"; then
    rm -f "$STAGED" || return 1
  fi
  return 0
}
rollback() {
  trap - HUP INT TERM
  ok=1
  consume_staged || ok=0
  if [ "$launched" = 1 ]; then stop || ok=0; fi
  if [ "$boot_changed" = 1 ]; then restore "$BOOT_OLD" "$BOOT_SCRIPT" || { BOOT_OLD=; ok=0; }; fi
  if [ "$ctl_changed" = 1 ]; then restore "$CTL_OLD" "$CTL" || { CTL_OLD=; ok=0; }; fi
  if [ "$bin_changed" = 1 ]; then restore "$BIN_OLD" "$BIN" || { BIN_OLD=; ok=0; }; fi
  if [ -f "$LOCK/previous" ]; then mv -f "$LOCK/previous" "$MANIFEST" || ok=0; else rm -f "$MANIFEST" || ok=0; fi
  if [ "$was_running" = 1 ]; then launch || ok=0; fi
  [ "$ok" = 1 ] || fail "回滚未完成，请检查保留的 .old 文件与日志"
  fail "更新失败，已回滚"
}
upgrade() {
  src="$STAGED"
  if [ "$1" = install ]; then
    src="$2/sb-edit"
    if [ -f "$STAGED" ] && ! same_file "$STAGED" "$src" && ! same_file "$STAGED" "$BIN"; then
      fail "已有其他暂存程序，请先移走后再安装"
    fi
  fi
  mkdir -p "$(dirname "$BIN")" || fail "无法准备二进制目录"
  BIN=$(filename "$BIN") || exit 1
  if [ "$1" = start ] && running; then echo "sb-edit 已运行"; return 0; fi
  if [ -f "$src" ] && ! same_file "$src" "$BIN"; then
    check_paths "$src" "$BOOT_SCRIPT" "$PID_FILE" "$STAMP" "$LOG_FILE" "$MANIFEST" "$STATE_DIR/edit.conf"
    if [ -f "$BIN" ] && ! owned bin "$BIN"; then
      [ "$BIN" = "$BOX_ROOT/bin/sb-edit" ] || fail "拒绝替换未登记的自定义二进制"
      case "$("$BIN" --version 2>/dev/null)" in 'sb-edit '*) ;; *) fail "拒绝覆盖其他程序" ;; esac
    fi
    BIN_TMP=$(mktemp "$BIN.new.XXXXXX") || exit 1
    cp "$src" "$BIN_TMP" && chmod 0755 "$BIN_TMP" || fail "无法准备更新"
    version=$("$BIN_TMP" --version 2>/dev/null) || fail "新程序无法运行或架构不匹配"
    case "$version" in 'sb-edit '*) ;; *) fail "新程序无法运行或架构不匹配" ;; esac
    BIN_OLD=$(save_old "$BIN") || fail "无法备份旧程序"
  else
    [ -x "$BIN" ] || fail "未找到可执行程序"
  fi
  if [ "$1" = install ]; then
    if ! same_file "$2/ctl.sh" "$CTL"; then
      if [ -f "$CTL" ] && ! owned ctl "$CTL"; then
        grep -Fq 'sb-edit control script for Android Root' "$CTL" || fail "拒绝覆盖其他控制脚本"
      fi
      CTL_TMP=$(mktemp "$CTL.new.XXXXXX") || exit 1
      cp "$2/ctl.sh" "$CTL_TMP" && sh -n "$CTL_TMP" && chmod 0755 "$CTL_TMP" || fail "无法准备控制脚本"
      CTL_OLD=$(save_old "$CTL") || fail "无法备份控制脚本"
    fi
    if [ "$3" != --no-boot ]; then
      prepare_boot || fail "无法准备开机脚本"
      BOOT_OLD=$(save_old "$BOOT_SCRIPT") || fail "无法备份开机脚本"
    fi
  fi
  if [ -f "$MANIFEST" ]; then cp "$MANIFEST" "$LOCK/previous" || exit 1; fi
  was_running=0
  if running; then was_running=1; fi
  bin_changed=0 ctl_changed=0 boot_changed=0 launched=0
  stop || fail "无法确认旧实例已停止"
  trap 'trap - HUP INT TERM; rollback' HUP INT TERM
  if [ -n "$BIN_TMP" ]; then
    mv -f "$BIN_TMP" "$BIN" || rollback
    bin_changed=1
    record bin "$BIN" || rollback
  fi
  if [ -n "$CTL_TMP" ]; then
    mv -f "$CTL_TMP" "$CTL" || rollback
    ctl_changed=1
    record ctl "$CTL" || rollback
  fi
  launch || rollback
  launched=1
  if [ -n "$BOOT_TMP" ]; then
    mv -f "$BOOT_TMP" "$BOOT_SCRIPT" || rollback
    boot_changed=1
    record boot "$BOOT_SCRIPT" || rollback
  fi
  trap 'exit 1' HUP INT TERM
  consume_staged || fail "已启动，清理暂存副本失败"
  echo "sb-edit 已启动"
}

check_paths() {
  while [ "$#" -gt 0 ]; do
    path=$1
    shift
    [ ! -L "$path" ] && [ ! -d "$path" ] || fail "管理路径不能是链接或目录"
    for other in "$@"; do
      if same_file "$path" "$other"; then fail "管理文件路径重叠"; fi
    done
  done
}
check_paths "$BIN" "$CTL" "$BOOT_SCRIPT" "$PID_FILE" "$STAMP" "$LOG_FILE" "$MANIFEST" "$STATE_DIR/edit.conf"
case "$1" in
  start|restart|install) upgrade "$@" ;;
  stop) stop || fail "进程归属不明或停止失败" ;;
  status) running || fail "sb-edit 未运行"; echo "sb-edit 运行中 (PID $PID)" ;;
  enable-boot) prepare_boot && mv -f "$BOOT_TMP" "$BOOT_SCRIPT" && record boot "$BOOT_SCRIPT" || fail "启用失败" ;;
  disable-boot) remove_owned boot "$BOOT_SCRIPT" || fail "停用失败" ;;
  uninstall)
    stop || fail "停止失败"
    remove_owned boot "$BOOT_SCRIPT" && remove_owned bin "$BIN" && remove_owned log "$LOG_FILE" &&
      remove_owned ctl "$CTL" && rm -f "$MANIFEST" || fail "卸载失败"
    cleanup
    trap - EXIT
    rmdir "$STATE_DIR" 2>/dev/null || :
    echo "已移除本实例登记的文件，保留共享数据"
    ;;
  *) fail "用法: sh ctl.sh {start|stop|restart|status|enable-boot|disable-boot|uninstall}" ;;
esac
