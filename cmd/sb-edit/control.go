package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

func detectProxyScript(br string) (string, string, string) {
	tp := filepath.Join(br, "scripts", "box.tproxy")
	if _, err := os.Stat(tp); err == nil {
		return tp, "start", "stop"
	}
	ip := filepath.Join(br, "scripts", "box.iptables")
	if _, err := os.Stat(ip); err == nil {
		return ip, "enable", "disable"
	}
	return "", "", ""
}

func runShellScript(sp, arg string) (string, error) {
	sh := "/system/bin/sh"
	if _, err := os.Stat(sh); err != nil {
		sh = "sh"
	}
	return runCmdTimeout(30*time.Second, filepath.Dir(sp), sh, sp, arg)
}

func controlService(wd, br, act, cfgFile string) serviceResult {
	b4 := detectBox4(wd, br)
	bn := "sing-box"
	if b4 != nil && b4.BinName != "" {
		bn = b4.BinName
	}
	if act == "status" {
		r := isProcessRunning(bn)
		m := "sing-box 未运行"
		if r {
			m = "sing-box 运行中"
		}
		return serviceResult{OK: true, Running: &r, Message: m}
	}
	if act == "emergency-recover" {
		act = "recover"
	}
	if runtime.GOOS == "windows" {
		return controlWinSvc(wd, br, act, cfgFile, false)
	}
	return controlUnixSvc(wd, br, bn, act, cfgFile)
}

func startDetached(c *exec.Cmd) error {
	if err := c.Start(); err != nil {
		return err
	}
	go func() { _ = c.Wait() }()
	return nil
}

func controlWinSvc(wd, br, act, cfgFile string, skipCheck bool) serviceResult {
	sv, pv := filepath.Join(wd, "sing-box.start.vbs"), filepath.Join(wd, "sing-box.stop.vbs")
	bin := findSingBoxBin(wd, br)
	targetRel := strings.TrimPrefix(strings.TrimSpace(cfgFile), "./")
	if targetRel == "" {
		targetRel = "config.json"
	}
	targetFull, pathErr := resolveSafeFilePath(wd, targetRel)
	if pathErr != nil {
		return serviceResult{OK: false, Message: "非法配置文件路径: " + pathErr.Error()}
	}
	if !skipCheck && (act == "start" || act == "restart") {
		if chk := checkDiskConfigBeforeStart(wd, br, targetRel); chk != nil && !chk.OK {
			return serviceResult{OK: false, Message: "sing-box check 未通过，已中止：\n" + chk.Output}
		}
	}

	switch act {
	case "start":
		if _, err := os.Stat(sv); err == nil && targetRel == "config.json" {
			c := exec.Command("wscript.exe", sv)
			c.Dir = wd
			hideWindow(c)
			if err := startDetached(c); err != nil {
				return serviceResult{OK: false, Message: err.Error()}
			}
			return serviceResult{OK: true, Message: "已调用 sing-box.start.vbs（含 NRPT 防泄漏）启动"}
		}
		if bin == "" {
			return serviceResult{OK: false, Message: "未找到 sing-box.exe"}
		}
		c := exec.Command(bin, "run", "-D", wd, "-c", targetFull)
		c.Dir = wd
		hideWindow(c)
		if err := startDetached(c); err != nil {
			return serviceResult{OK: false, Message: err.Error()}
		}
		return serviceResult{OK: true, Message: "已启动 sing-box.exe (" + targetRel + ")"}
	case "stop":
		if _, err := os.Stat(pv); err == nil {
			_, _ = runCmdTimeout(15*time.Second, wd, "wscript.exe", pv)
			return serviceResult{OK: true, Message: "已调用 sing-box.stop.vbs（含清理 NRPT）"}
		}
		killExactCoreProcess("sing-box.exe")
		return serviceResult{OK: true, Message: "已终止 sing-box.exe"}
	case "restart":
		if _, err := os.Stat(pv); err == nil {
			_, _ = runCmdTimeout(15*time.Second, wd, "wscript.exe", pv)
			time.Sleep(2500 * time.Millisecond)
		} else {
			killExactCoreProcess("sing-box.exe")
			time.Sleep(800 * time.Millisecond)
		}
		return controlWinSvc(wd, br, "start", targetRel, true)
	case "recover":
		logs := []string{}
		if _, err := os.Stat(pv); err == nil {
			_, _ = runCmdTimeout(15*time.Second, wd, "wscript.exe", pv)
			logs = append(logs, "已调用 stop.vbs")
		}
		killExactCoreProcess("sing-box.exe")
		logs = append(logs, "已终止 sing-box.exe")
		ps := "Get-DnsClientNrptRule -EA SilentlyContinue | ? { $_.Comment -like '*sing-box*' -or $_.Namespace -eq '.' } | Remove-DnsClientNrptRule -Force -EA SilentlyContinue; ipconfig /flushdns | Out-Null"
		if out, err := runCmdTimeout(12*time.Second, wd, "powershell.exe", "-NoProfile", "-Command", ps); err == nil {
			logs = append(logs, "已清理 NRPT 并刷新 DNS")
		} else if out != "" {
			logs = append(logs, out)
		}
		r := isProcessRunning("sing-box.exe")
		return serviceResult{OK: true, Running: &r, Message: "紧急恢复完成：" + strings.Join(logs, "；")}
	}
	return serviceResult{OK: false, Message: "不支持的操作: " + act}
}
