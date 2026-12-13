//go:build windows

package main

import (
	"os"
	"os/exec"
	"strings"
	"syscall"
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
	_ = cmd.Start()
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
	cmd := exec.Command("tasklist.exe", "/FI", "IMAGENAME eq "+binName, "/NH")
	hideWindow(cmd)
	out, err := cmd.Output()
	if err != nil {
		return false
	}
	return strings.Contains(strings.ToLower(string(out)), strings.ToLower(binName))
}

func killExactCoreProcess(binName string) {
	if binName == "" {
		binName = "sing-box.exe"
	}
	if !strings.HasSuffix(strings.ToLower(binName), ".exe") {
		binName += ".exe"
	}
	cmd := exec.Command("taskkill.exe", "/F", "/IM", binName)
	hideWindow(cmd)
	_ = cmd.Run()
}

func detectPlatformLabel(hasBox4 bool) string {
	return "windows"
}
