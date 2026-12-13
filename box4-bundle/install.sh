#!/system/bin/sh
# One-shot zero-reboot installer for sb-edit on Android Root (box4 / KernelSU / Magisk)
set -e

SELF_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
BOX_ROOT="/data/adb/box"

if [ "$(id -u)" -ne 0 ]; then
  echo "请使用 root 权限运行: su -c 'sh $SELF_DIR/install.sh'"
  exit 1
fi

if [ ! -f "$SELF_DIR/sb-edit" ]; then
  echo "未找到 $SELF_DIR/sb-edit 二进制文件"
  exit 1
fi

mkdir -p "${BOX_ROOT}/bin" "${BOX_ROOT}/sbedit"

# Stop old instance if upgrading in-place
if [ -x "${BOX_ROOT}/sbedit/ctl.sh" ]; then
  sh "${BOX_ROOT}/sbedit/ctl.sh" stop || true
fi

cp -f "$SELF_DIR/sb-edit" "${BOX_ROOT}/bin/sb-edit"
chmod 0755 "${BOX_ROOT}/bin/sb-edit"

cp -f "$SELF_DIR/ctl.sh" "${BOX_ROOT}/sbedit/ctl.sh"
chmod 0755 "${BOX_ROOT}/sbedit/ctl.sh"

# Enable /data/adb/service.d boot autostart unless --no-boot is passed
if [ "$1" != "--no-boot" ]; then
  sh "${BOX_ROOT}/sbedit/ctl.sh" enable-boot
fi

sh "${BOX_ROOT}/sbedit/ctl.sh" start
echo ""
echo "安装完成（免模块、免重启）！"
echo "浏览器直接打开: http://127.0.0.1:9099"
echo "提示: 在浏览器菜单点【添加到主屏幕】即可作为独立全屏 App 使用。"
