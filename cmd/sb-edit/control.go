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
	if tp, err := safeRegularFile(br, "scripts/box.tproxy"); err == nil {
		return tp, "start", "stop"
	}
	if ip, err := safeRegularFile(br, "scripts/box.iptables"); err == nil {
		return ip, "enable", "disable"
	}
	return "", "", ""
}

func runShellScript(sp, arg string) (string, error) {
	if err := checkPathComponents(sp); err != nil {
		return "", err
	}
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
	// External stop scripts may kill by image name or delete unrelated NRPT rules.
	if act == "stop" || act == "recover" {
		return stopAndCleanup(wd, br, targetRel, act == "recover", windowsStopOps{
			stop: stopWorkspace, scan: scopedProcesses, cleanup: cleanNRPT, flush: flushDNS,
		})
	}
	if act == "restart" {
		if err := stopWorkspace(wd, br, targetRel); err != nil {
			return serviceResult{Message: "停止失败: " + err.Error()}
		}
	}
	if sv, e := safeRegularFile(wd, "sing-box.start.vbs"); e == nil && samePath(targetFull, filepath.Join(wd, "config.json")) {
		_, err = runCmdTimeout(35*time.Second, wd, "wscript.exe", "//B", sv)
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
