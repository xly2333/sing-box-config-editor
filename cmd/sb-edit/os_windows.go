//go:build windows

package main

import (
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

func hideWindow(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.HideWindow = true
}

func openBrowser(url string) {
	cmd := exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	hideWindow(cmd)
	_ = startDetached(cmd)
}

type fileOwnership struct {
	mode os.FileMode
}

func captureFileOwnership(path string) fileOwnership {
	if fi, err := os.Stat(path); err == nil {
		return fileOwnership{mode: fi.Mode().Perm()}
	}
	return fileOwnership{mode: 0644}
}

func applyFileOwnership(path string, own fileOwnership) {}

func isProcessRunning(binName string) bool {
	if binName == "" {
		binName = "sing-box.exe"
	}
	if !strings.HasSuffix(strings.ToLower(binName), ".exe") {
		binName += ".exe"
	}
	out, err := runCmdTimeout(5*time.Second, "", "tasklist.exe", "/FI", "IMAGENAME eq "+binName, "/NH")
	if err != nil {
		return false
	}
	return strings.Contains(strings.ToLower(out), strings.ToLower(binName))
}

func killExactCoreProcess(binName string) {
	if binName == "" {
		binName = "sing-box.exe"
	}
	if !strings.HasSuffix(strings.ToLower(binName), ".exe") {
		binName += ".exe"
	}
	_, _ = runCmdTimeout(5*time.Second, "", "taskkill.exe", "/F", "/IM", binName)
}

func detectPlatformLabel(hasBox4 bool) string {
	return "windows"
}
