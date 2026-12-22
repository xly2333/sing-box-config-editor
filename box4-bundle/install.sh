#!/system/bin/sh
# One-shot zero-reboot installer for sb-edit on Android Root (box4 / KernelSU / Magisk)
set -e

SELF_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
BOX_ROOT="${BOX_ROOT:-/data/adb/box}"

if [ "$(id -u)" -ne 0 ]; then
  echo "请使用 root 权限运行: su -c 'sh $SELF_DIR/install.sh'"
  exit 1
fi

if [ ! -f "$SELF_DIR/sb-edit" ]; then
  echo "未找到 $SELF_DIR/sb-edit 二进制文件"
  exit 1
fi

if [ ! -f "$SELF_DIR/ctl.sh" ]; then
  echo "未找到 $SELF_DIR/ctl.sh 控制脚本"
  exit 1
fi

mkdir -p "${BOX_ROOT}/bin" "${BOX_ROOT}/sbedit"

# Stop old instance if upgrading in-place
if [ -f "${BOX_ROOT}/sbedit/ctl.sh" ]; then
  sh "${BOX_ROOT}/sbedit/ctl.sh" stop || true
fi

# Atomic replace avoids ETXTBSY if an older sb-edit process is still executing
TARGET_BIN="${BOX_ROOT}/bin/sb-edit"
if [ "$SELF_DIR/sb-edit" != "$TARGET_BIN" ]; then
  TMP_BIN="${TARGET_BIN}.new.$$"
  cp -f "$SELF_DIR/sb-edit" "$TMP_BIN"
  chmod 0755 "$TMP_BIN"
  mv -f "$TMP_BIN" "$TARGET_BIN"
else
  chmod 0755 "$TARGET_BIN"
fi

TARGET_CTL="${BOX_ROOT}/sbedit/ctl.sh"
if [ "$SELF_DIR/ctl.sh" != "$TARGET_CTL" ]; then
  cp -f "$SELF_DIR/ctl.sh" "$TARGET_CTL"
fi
chmod 0755 "$TARGET_CTL"

# Enable /data/adb/service.d boot autostart unless --no-boot is passed
if [ "$1" != "--no-boot" ]; then
  sh "$TARGET_CTL" enable-boot
fi

sh "$TARGET_CTL" start
echo ""
echo "安装完成（免模块、免重启）！"
echo "浏览器直接打开: http://127.0.0.1:9099"
echo "提示: 在浏览器菜单点【添加到主屏幕】即可作为独立全屏 App 使用。"
