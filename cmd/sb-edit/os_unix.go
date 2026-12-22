//go:build !windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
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

func isZombieProc(pidDir string) bool {
	b, err := os.ReadFile(filepath.Join(pidDir, "stat"))
	if err != nil {
		return false
	}
	s := string(b)
	idx := strings.LastIndexByte(s, ')')
	if idx < 0 || idx+2 >= len(s) {
		return false
	}
	st := s[idx+2]
	return st == 'Z' || st == 'X' || st == 'x'
}

func matchProcBin(pidDir, binName string) bool {
	if isZombieProc(pidDir) {
		return false
	}
	if commBytes, err := os.ReadFile(filepath.Join(pidDir, "comm")); err == nil {
		if strings.TrimSpace(string(commBytes)) == binName {
			return true
		}
	}
	if cmdBytes, err := os.ReadFile(filepath.Join(pidDir, "cmdline")); err == nil && len(cmdBytes) > 0 {
		parts := strings.Split(string(cmdBytes), "\x00")
		if len(parts) > 0 && filepath.Base(parts[0]) == binName {
			return true
		}
	}
	return false
}

func findMatchingPIDs(binName string) ([]int, bool) {
	myPID := os.Getpid()
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil, false
	}
	var pids []int
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		pid, err := strconv.Atoi(e.Name())
		if err != nil || pid == myPID {
			continue
		}
		if matchProcBin(filepath.Join("/proc", e.Name()), binName) {
			pids = append(pids, pid)
		}
	}
	return pids, true
}

func isProcessRunning(binName string) bool {
	if binName == "" {
		binName = "sing-box"
	}
	if pids, ok := findMatchingPIDs(binName); ok {
		return len(pids) > 0
	}
	out, err := runCmdTimeout(5*time.Second, "", "pidof", binName)
	return err == nil && strings.TrimSpace(out) != ""
}

func killExactCoreProcess(binName string) {
	if binName == "" {
		binName = "sing-box"
	}
	pids, ok := findMatchingPIDs(binName)
	if !ok {
		_, _ = runCmdTimeout(5*time.Second, "", "killall", binName)
		return
	}
	for _, pid := range pids {
		if proc, err := os.FindProcess(pid); err == nil {
			_ = proc.Signal(syscall.SIGTERM)
		}
	}
	if len(pids) == 0 {
		return
	}
	for i := 0; i < 10; i++ {
		time.Sleep(100 * time.Millisecond)
		if !isProcessRunning(binName) {
			return
		}
	}
	if remain, ok2 := findMatchingPIDs(binName); ok2 {
		for _, pid := range remain {
			if proc, err := os.FindProcess(pid); err == nil {
				_ = proc.Signal(syscall.SIGKILL)
			}
		}
		time.Sleep(150 * time.Millisecond)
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
