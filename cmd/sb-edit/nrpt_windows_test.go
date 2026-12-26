package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	sbedit "github.com/xly2333/sing-box-config-editor"
)

func TestRecoveryNRPTOwnership(t *testing.T) {
	fixture := func(name string) string {
		data, err := os.ReadFile(filepath.Join("..", "..", "server", "test", name))
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	script := fixture("nrpt-fixture.ps1") + "\n" + sbedit.RecoverNRPT
	dir := t.TempDir()
	for _, tc := range []struct{ config, want string }{
		{fixture("nrpt-config.jsonc"), "exact dual v4 v6"},
		{"{}", "exact"},
		{fixture("nrpt-config.jsonc") + "!", "exact"},
	} {
		if err := os.WriteFile(filepath.Join(dir, "config.json"), []byte(tc.config), 0600); err != nil {
			t.Fatal(err)
		}
		out, err := runCmdEnv(12*time.Second, dir, recoveryEnv(dir), "powershell.exe",
			"-NoProfile", "-NonInteractive", "-Command", script)
		if err != nil || strings.Join(strings.Fields(out), " ") != tc.want {
			t.Fatalf("unexpected cleanup %q (want %q), error %v", out, tc.want, err)
		}
	}
}
