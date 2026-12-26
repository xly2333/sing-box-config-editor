package main

import (
	"errors"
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
	if act == "status" {
		ps, _, err := scopedProcesses(wd, br, cfgFile)
		if err != nil {
			return serviceResult{Message: err.Error()}
		}
		r := len(ps) > 0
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
		return controlWinSvc(wd, br, act, cfgFile)
	}
	return controlUnixSvc(wd, br, act, cfgFile)
}

func startDetached(c *exec.Cmd) error {
	if err := c.Start(); err != nil {
		return err
	}
	go func() { _ = c.Wait() }()
	return nil
}

func controlWinSvc(wd, br, act, cfgFile string) serviceResult {
	if act != "start" && act != "restart" && act != "recover" && act != "stop" {
		return serviceResult{Message: "不支持的服务操作"}
	}
	targetRel := firstNonEmpty(strings.TrimSpace(cfgFile), "config.json")
	targetFull, err := resolveSafeFilePath(wd, targetRel)
	if err != nil {
		return serviceResult{Message: err.Error()}
	}
	if act == "start" || act == "restart" {
		if chk := checkDiskConfigBeforeStart(wd, br, targetRel); !chk.OK {
			return serviceResult{Message: "无法启动: " + chk.Output}
		}
	}
	if act != "start" {
		// External stop scripts may kill by image name or delete unrelated NRPT rules.
		err = stopWorkspace(wd, br, cfgFile)
		if act == "recover" {
			marker := strings.ReplaceAll("sb-edit:"+filepath.Clean(wd), "'", "''")
			ps := `$ErrorActionPreference='Stop'; $owner='` + marker + `'; function Get-OwnedRules { Get-DnsClientNrptRule | Where-Object { $_.Comment -ceq $owner } }; Get-OwnedRules | Remove-DnsClientNrptRule -Force; if (Get-OwnedRules) { throw 'NRPT cleanup failed' }`
			_, cleanup := runCmdTimeout(12*time.Second, wd, "powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps)
			_, flush := runCmdTimeout(5*time.Second, wd, "ipconfig.exe", "/flushdns")
			err = errors.Join(err, cleanup, flush)
		}
		if err != nil {
			return serviceResult{Message: "停止或恢复失败: " + err.Error()}
		}
		if act != "restart" {
			msg := "当前工作区内核已停止"
			if act == "recover" {
				msg += "，已刷新 DNS，仅清理当前工作区标记的 NRPT 规则，其他规则已保留"
			}
			return serviceResult{OK: true, Message: msg}
		}
	}
	sv := filepath.Join(wd, "sing-box.start.vbs")
	if _, e := os.Stat(sv); e == nil && samePath(targetFull, filepath.Join(wd, "config.json")) {
		_, err = runCmdTimeout(20*time.Second, wd, "wscript.exe", "//B", sv)
	} else {
		bin := findSingBoxBin(wd, br)
		if bin == "" {
			return serviceResult{Message: "找不到内核"}
		}
		cmd := exec.Command(bin, "run", "-D", wd, "-c", targetFull)
		cmd.Dir = wd
		hideWindow(cmd)
		err = startDetached(cmd)
	}
	if err == nil {
		err = waitForStart(wd, br, targetRel)
	}
	if err != nil {
		return serviceResult{Message: "启动失败: " + err.Error()}
	}
	return serviceResult{OK: true, Message: "已启动 " + targetRel}
}
