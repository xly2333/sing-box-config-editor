package main

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type checkResult struct {
	OK      bool   `json:"ok"`
	Skipped bool   `json:"skipped,omitempty"`
	Output  string `json:"output"`
}

type serviceResult struct {
	OK      bool   `json:"ok"`
	Running *bool  `json:"running,omitempty"`
	Message string `json:"message"`
}

func runCmdTimeout(timeout time.Duration, dir, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	if dir != "" {
		cmd.Dir = dir
	}
	hideWindow(cmd)
	var buf bytes.Buffer
	cmd.Stdout = &buf
	cmd.Stderr = &buf
	err := cmd.Run()
	return strings.TrimSpace(buf.String()), err
}

func findSingBoxBin(workDir, explicitBoxRoot string) string {
	exeName := "sing-box"
	if runtime.GOOS == "windows" {
		exeName = "sing-box.exe"
	}
	br := detectBoxRoot(workDir, explicitBoxRoot)
	candidates := []string{
		filepath.Join(workDir, exeName),
		filepath.Join(br, "bin", exeName),
		filepath.Join(br, "bin", "sing-box"),
		"/data/adb/box/bin/sing-box",
	}
	for _, c := range candidates {
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			return c
		}
	}
	if runtime.GOOS != "windows" {
		for _, p := range []string{"/data/adb/box/bin/sing-box15", "/data/adb/box/bin/sing-box14"} {
			if st, err := os.Stat(p); err == nil && !st.IsDir() {
				return p
			}
		}
	}
	return ""
}

func getCoreVersion(bin string) string {
	if bin == "" {
		return ""
	}
	out, err := runCmdTimeout(5*time.Second, "", bin, "version")
	if err != nil && out == "" {
		return ""
	}
	lines := strings.Split(strings.ReplaceAll(out, "\r\n", "\n"), "\n")
	for _, l := range lines {
		t := strings.TrimSpace(l)
		if strings.HasPrefix(t, "sing-box version") {
			return t
		}
	}
	if len(lines) > 0 {
		return strings.TrimSpace(lines[0])
	}
	return ""
}

func runSingBoxCheck(workDir, explicitBoxRoot, content string) checkResult {
	bin := findSingBoxBin(workDir, explicitBoxRoot)
	if bin == "" {
		return checkResult{OK: false, Skipped: true, Output: "未找到 sing-box 可执行文件，跳过内核预检。"}
	}
	tmpPath := filepath.Join(workDir, fmt.Sprintf(".config.check.%d.tmp.json", time.Now().UnixNano()))
	if err := os.WriteFile(tmpPath, normalizeLFBytes([]byte(content)), 0644); err != nil {
		return checkResult{OK: false, Output: "写入临时预检文件失败: " + err.Error()}
	}
	defer os.Remove(tmpPath)

	out, err := runCmdTimeout(15*time.Second, workDir, bin, "check", "-D", workDir, "-c", tmpPath, "--disable-color")
	if err != nil {
		if out == "" {
			out = err.Error()
		}
		return checkResult{OK: false, Output: out}
	}
	if out == "" {
		out = "sing-box check 通过（0 错误）"
	}
	return checkResult{OK: true, Output: out}
}

func checkDiskConfigBeforeStart(workDir, explicitBoxRoot, configFile string) *checkResult {
	rel := strings.TrimSpace(configFile)
	if rel == "" {
		rel = "config.json"
	}
	cfgPath, err := resolveSafePath(workDir, rel)
	if err != nil {
		return &checkResult{OK: false, Output: err.Error()}
	}
	b, err := os.ReadFile(cfgPath)
	if err != nil {
		return nil
	}
	r := runSingBoxCheck(workDir, explicitBoxRoot, string(b))
	if r.Skipped {
		return nil
	}
	return &r
}
