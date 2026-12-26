package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type coreProcess struct {
	pid      int
	started  int64
	exe, cwd string
	args     []string
}

func sameFile(a, b string) bool {
	if samePath(a, b) {
		return true
	}
	x, e1 := os.Stat(a)
	y, e2 := os.Stat(b)
	return e1 == nil && e2 == nil && os.SameFile(x, y)
}

// Resolve the actual run arguments. Missing or ambiguous paths cannot establish ownership.
func (p coreProcess) belongs(bin, wd, config string) bool {
	if !sameFile(bin, p.exe) {
		return false
	}
	var dir, cfg string
	run := false
	for i := 0; i < len(p.args); i++ {
		arg := p.args[i]
		key, val, eq := strings.Cut(arg, "=")
		switch key {
		case "run":
			run = true
		case "-C", "--config-directory":
			return false
		case "-D", "--directory", "-c", "--config":
			if !eq {
				i++
				if i >= len(p.args) {
					return false
				}
				val = p.args[i]
			}
			if val == "" {
				return false
			}
			if key == "-D" || key == "--directory" {
				if dir != "" {
					return false
				}
				dir = val
			} else {
				if cfg != "" {
					return false
				}
				cfg = val
			}
		}
	}
	if !run {
		return false
	}
	if dir != "" {
		if !filepath.IsAbs(dir) || !sameFile(dir, wd) {
			return false
		}
	} else if p.cwd != "" && !sameFile(p.cwd, wd) {
		return false
	}
	if cfg == "" {
		if dir == "" && p.cwd == "" {
			return false
		}
		cfg = "config.json"
	}
	if !filepath.IsAbs(cfg) {
		if dir == "" && p.cwd == "" {
			return false
		}
		cfg = filepath.Join(wd, cfg)
	}
	rel, err := filepath.Rel(wd, cfg)
	if err != nil || !filepath.IsLocal(rel) || rel == "." {
		return false
	}
	if config == "" {
		return true
	}
	full, err := resolveSafeFilePath(wd, config)
	return err == nil && sameFile(cfg, full)
}

func scopedProcesses(wd, br, config string) ([]coreProcess, bool, error) {
	bin := findSingBoxBin(wd, br)
	if bin == "" {
		return nil, false, errors.New("未找到内核，无法核实进程归属")
	}
	all, err := listCoreProcesses(filepath.Base(bin))
	if err != nil {
		return nil, false, err
	}
	var own []coreProcess
	foreign := false
	for _, p := range all {
		if p.belongs(bin, wd, config) {
			own = append(own, p)
		} else {
			foreign = true
		}
	}
	return own, foreign, nil
}

func stopWorkspace(wd, br, config string) error {
	procs, foreign, err := scopedProcesses(wd, br, config)
	if err != nil {
		return err
	}
	if len(procs) == 0 && foreign {
		return errors.New("同名进程不属于当前目录或配置，已拒绝停止")
	}
	if len(procs) > 1 {
		return errors.New("存在多个匹配的内核实例，无法安全停止")
	}
	if len(procs) == 0 {
		return nil
	}
	return stopCore(procs[0])
}

func workspaceRunning(wd, br string) bool {
	procs, _, err := scopedProcesses(wd, br, "")
	return err == nil && len(procs) > 0
}

func waitForStart(wd, br, rel string) error {
	for i := 0; i < 5; i++ {
		time.Sleep(250 * time.Millisecond)
		ps, _, err := scopedProcesses(wd, br, rel)
		if err != nil {
			return err
		}
		if len(ps) == 1 {
			return nil
		}
	}
	return errors.New("未确认目标配置的内核已启动")
}
