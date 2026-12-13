//go:build !windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

func hideWindow(cmd *exec.Cmd) {}

func openBrowser(url string) {}

type fileOwnership struct {
	has  bool
	uid  int
	gid  int
	mode os.FileMode
}

func captureFileOwnership(path string) fileOwnership {
	fi, err := os.Stat(path)
	if err != nil {
		return fileOwnership{mode: 0644}
	}
	res := fileOwnership{mode: fi.Mode().Perm()}
	if res.mode == 0 {
		res.mode = 0644
	}
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		res.has = true
		res.uid = int(st.Uid)
		res.gid = int(st.Gid)
	}
	return res
}

func applyFileOwnership(path string, own fileOwnership) {
	mode := own.mode
	if mode == 0 {
		mode = 0644
	}
	_ = os.Chmod(path, mode)
	if own.has {
		_ = os.Chown(path, own.uid, own.gid)
	}
}

func isProcessRunning(binName string) bool {
	if binName == "" {
		binName = "sing-box"
	}
	myPID := os.Getpid()
	entries, err := os.ReadDir("/proc")
	if err == nil {
		for _, e := range entries {
			if !e.IsDir() {
				continue
			}
			pid, err := strconv.Atoi(e.Name())
			if err != nil || pid == myPID {
				continue
			}
			if commBytes, err := os.ReadFile(filepath.Join("/proc", e.Name(), "comm")); err == nil {
				if strings.TrimSpace(string(commBytes)) == binName {
					return true
				}
			}
			if cmdBytes, err := os.ReadFile(filepath.Join("/proc", e.Name(), "cmdline")); err == nil && len(cmdBytes) > 0 {
				parts := strings.Split(string(cmdBytes), "\x00")
				if len(parts) > 0 && filepath.Base(parts[0]) == binName {
					return true
				}
			}
		}
		return false
	}
	out, err := exec.Command("pidof", binName).Output()
	return err == nil && strings.TrimSpace(string(out)) != ""
}

func killExactCoreProcess(binName string) {
	if binName == "" {
		binName = "sing-box"
	}
	myPID := os.Getpid()
	entries, err := os.ReadDir("/proc")
	if err != nil {
		_ = exec.Command("killall", binName).Run()
		return
	}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		pid, err := strconv.Atoi(e.Name())
		if err != nil || pid == myPID {
			continue
		}
		match := false
		if commBytes, err := os.ReadFile(filepath.Join("/proc", e.Name(), "comm")); err == nil {
			if strings.TrimSpace(string(commBytes)) == binName {
				match = true
			}
		}
		if !match {
			if cmdBytes, err := os.ReadFile(filepath.Join("/proc", e.Name(), "cmdline")); err == nil && len(cmdBytes) > 0 {
				parts := strings.Split(string(cmdBytes), "\x00")
				if len(parts) > 0 && filepath.Base(parts[0]) == binName {
					match = true
				}
			}
		}
		if match {
			if proc, err := os.FindProcess(pid); err == nil {
				_ = proc.Signal(syscall.SIGTERM)
			}
		}
	}
}

func detectPlatformLabel(hasBox4 bool) string {
	if hasBox4 {
		return "android"
	}
	if _, err := os.Stat("/system/bin/sh"); err == nil {
		return "android"
	}
	return "linux"
}
