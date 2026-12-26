#!/system/bin/sh
# The control script owns the lock and the whole install/upgrade transaction.
set -eu
SELF_DIR=$(CDPATH= cd -P "$(dirname "$0")" && pwd -P)
if [ "$(id -u)" != 0 ]; then
  echo "请使用 root 权限运行 install.sh" >&2
  exit 1
fi
[ -f "$SELF_DIR/sb-edit" ] && [ -f "$SELF_DIR/ctl.sh" ] || {
  echo "缺少 sb-edit 或 ctl.sh" >&2
  exit 1
}
sh -n "$SELF_DIR/ctl.sh"
BOX_ROOT=${BOX_ROOT:-/data/adb/box}
export BOX_ROOT
exec sh "$SELF_DIR/ctl.sh" install "$SELF_DIR" "${1:-}"
