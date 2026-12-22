#!/system/bin/sh
SKIPUNZIP=0

ui_print "*****************************************"
ui_print "  sing-box 配置修改器 WebUI (KernelSU)"
ui_print "  适配 box4magisk / sing-box 1.14/1.15"
ui_print "*****************************************"

if [ -f "/data/adb/box/sing-box/config.json" ]; then
  ui_print "- 已检测到 sing-box 配置: /data/adb/box/sing-box/config.json"
else
  ui_print "! 未检测到 /data/adb/box/sing-box/config.json，可在 WebUI 中自定义路径"
fi

if [ -f "/data/adb/box/scripts/tproxy.conf" ]; then
  ui_print "- 已检测到 box4magisk 配置: /data/adb/box/scripts/tproxy.conf"
elif [ -f "/data/adb/box/scripts/box.config" ]; then
  ui_print "- 已检测到 box4magisk 配置: /data/adb/box/scripts/box.config"
elif [ -f "/data/adb/box/settings.ini" ]; then
  ui_print "- 已检测到 Box for Root 配置: /data/adb/box/settings.ini"
fi

if [ -x "/data/adb/box/bin/sing-box" ]; then
  VER=$(/data/adb/box/bin/sing-box version 2>/dev/null | head -n 1)
  ui_print "- 检测到内核: $VER"
fi

set_perm_recursive "$MODPATH/webroot" 0 0 0755 0644
ui_print "- 安装完成！重启后在 KernelSU 模块页点击【打开 WebUI】即可使用。"
