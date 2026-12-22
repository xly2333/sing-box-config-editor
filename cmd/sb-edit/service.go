package main

import (
	"bytes"
	"context"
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
	var candidates []string
	if b4 := detectBox4(workDir, explicitBoxRoot); b4 != nil && b4.BinName != "" {
		bn := b4.BinName
		if runtime.GOOS == "windows" && !strings.HasSuffix(strings.ToLower(bn), ".exe") {
			bn += ".exe"
		}
		candidates = append(candidates, filepath.Join(br, "bin", bn), filepath.Join(workDir, bn))
	}
	candidates = append(candidates,
		filepath.Join(workDir, exeName),
		filepath.Join(br, "bin", exeName),
		filepath.Join(br, "bin", "sing-box"),
		"/data/adb/box/bin/sing-box",
	)
	if runtime.GOOS != "windows" {
		candidates = append(candidates,
			filepath.Join(br, "bin", "sing-box15"),
			filepath.Join(br, "bin", "sing-box14"),
			"/data/adb/box/bin/sing-box15",
			"/data/adb/box/bin/sing-box14",
		)
	}
	for _, c := range candidates {
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			return c
		}
	}
	if p, err := exec.LookPath(exeName); err == nil && p != "" {
		return p
	}
	return ""
}

func getCoreVersion(bin string) string {
	if bin == "" {
		return ""
	}
	out, err := runCmdTimeout(5*time.Second, "", bin, "version")
	if err != nil {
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
	f, err := os.CreateTemp(workDir, ".config.check.*.tmp.json")
	if err != nil {
		return checkResult{OK: false, Output: "写入临时预检文件失败: " + err.Error()}
	}
	tmpPath := f.Name()
	defer os.Remove(tmpPath)
	if _, err := f.Write(normalizeLFBytes([]byte(content))); err != nil {
		_ = f.Close()
		return checkResult{OK: false, Output: "写入临时预检文件失败: " + err.Error()}
	}
	_ = f.Close()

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
	cfgPath, err := resolveSafeFilePath(workDir, rel)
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
