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

func isReparsePoint(os.FileInfo) bool { return false }

func publishNewFile(tmp, target string) error {
	return os.Link(tmp, target)
}

func hideWindow(cmd *exec.Cmd) {}

func openBrowser(url string) error { return nil }

func applyFileOwnership(f *os.File, info os.FileInfo) error {
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return syscall.EINVAL
	}
	if err := f.Chown(int(st.Uid), int(st.Gid)); err != nil {
		return err
	}
	return f.Chmod(info.Mode().Perm())
}

func readCore(pid int) (coreProcess, error) {
	dir := filepath.Join("/proc", strconv.Itoa(pid))
	p := coreProcess{pid: pid}
	b, err := os.ReadFile(filepath.Join(dir, "stat"))
	if err != nil {
		return p, err
	}
	fields := strings.Fields(string(b[strings.LastIndexByte(string(b), ')')+1:]))
	if len(fields) < 20 || strings.Contains("ZXx", fields[0]) {
		return p, os.ErrNotExist
	}
	p.started, err = strconv.ParseInt(fields[19], 10, 64)
	if err != nil {
		return p, err
	}
	p.exe, err = os.Readlink(filepath.Join(dir, "exe"))
	if err != nil {
		return p, err
	}
	p.cwd, _ = os.Readlink(filepath.Join(dir, "cwd"))
	b, err = os.ReadFile(filepath.Join(dir, "cmdline"))
	if err != nil {
		return p, err
	}
	p.args = strings.Split(strings.TrimSuffix(string(b), "\x00"), "\x00")[1:]
	return p, nil
}

func listCoreProcesses(name string) ([]coreProcess, error) {
	dirs, err := os.ReadDir("/proc")
	if err != nil {
		return nil, err
	}
	var ps []coreProcess
	for _, d := range dirs {
		pid, err := strconv.Atoi(d.Name())
		if err != nil || pid <= 1 || pid == os.Getpid() {
			continue
		}
		p, err := readCore(pid)
		if err != nil {
			if b, e := os.ReadFile(filepath.Join("/proc", d.Name(), "comm")); e == nil && strings.TrimSpace(string(b)) == name && !os.IsNotExist(err) {
				return nil, err
			}
			continue
		}
		if filepath.Base(p.exe) == name {
			ps = append(ps, p)
		}
	}
	return ps, nil
}

func stopCore(p coreProcess) error {
	proc, err := os.FindProcess(p.pid)
	if err != nil {
		return err
	}
	defer proc.Release()
	for i := 0; i <= 25; i++ {
		now, err := readCore(p.pid)
		if err == nil && now.started != p.started {
			if i == 0 {
				return syscall.ESRCH
			}
			return nil
		}
		if os.IsNotExist(err) {
			return nil
		}
		if err != nil {
			return err
		}
		if p.exe != now.exe || strings.Join(now.args, "\x00") != strings.Join(p.args, "\x00") {
			return syscall.EPERM
		}
		if i == 0 || i == 15 {
			sig := syscall.SIGTERM
			if i == 15 {
				sig = syscall.SIGKILL
			}
			if err = proc.Signal(sig); err != nil && err != os.ErrProcessDone {
				return err
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	return syscall.ETIMEDOUT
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
