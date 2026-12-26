//go:build windows

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

func isReparsePoint(info os.FileInfo) bool {
	data, ok := info.Sys().(*syscall.Win32FileAttributeData)
	return ok && data.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0
}

// syscall.Rename uses MoveFileW without replace-existing semantics, including
// on removable volumes that cannot create hard links.
func publishNewFile(tmp, target string) error {
	return syscall.Rename(tmp, target)
}

func hideWindow(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.HideWindow = true
}

func openBrowser(url string) error {
	target, err := syscall.UTF16PtrFromString(url)
	if err != nil {
		return err
	}
	// Use the registered URL handler with SW_SHOWNORMAL. ShellExecute returns >32 on success.
	open := syscall.NewLazyDLL("shell32.dll").NewProc("ShellExecuteW")
	result, _, _ := open.Call(0, 0, uintptr(unsafe.Pointer(target)), 0, 0, 1)
	if result <= 32 {
		return fmt.Errorf("ShellExecuteW returned %d", result)
	}
	return nil
}

func applyFileOwnership(f *os.File, info os.FileInfo) error { return f.Chmod(info.Mode().Perm()) }

func imagePresent(name string) bool {
	snap, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return true
	}
	defer syscall.CloseHandle(snap)
	var row syscall.ProcessEntry32
	row.Size = uint32(unsafe.Sizeof(row))
	for err = syscall.Process32First(snap, &row); err == nil; err = syscall.Process32Next(snap, &row) {
		if strings.EqualFold(syscall.UTF16ToString(row.ExeFile[:]), name) {
			return true
		}
	}
	return err != syscall.ERROR_NO_MORE_FILES
}

func listCoreProcesses(name string) ([]coreProcess, error) {
	if !imagePresent(name) {
		return nil, nil
	}
	script := `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; $items=@(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq '` + strings.ReplaceAll(name, "'", "''") + `' } | ForEach-Object { @{id=$_.ProcessId; path=$_.ExecutablePath; args=$_.CommandLine; born=$_.CreationDate.ToFileTimeUtc()} }); ConvertTo-Json -InputObject $items -Compress`
	out, err := runCmdTimeout(8*time.Second, "", "powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script)
	if err != nil {
		return nil, err
	}
	var rows []struct {
		ID         int
		Path, Args string
		Born       int64
	}
	if json.Unmarshal([]byte(strings.TrimPrefix(out, "\uFEFF")), &rows) != nil {
		return nil, errors.New("无法读取进程信息")
	}
	var ps []coreProcess
	for _, row := range rows {
		if row.ID == os.Getpid() {
			continue
		}
		if row.ID <= 0 || row.Path == "" || row.Args == "" || row.Born <= 0 {
			return nil, errors.New("无法核实进程归属")
		}
		line, err := syscall.UTF16PtrFromString(row.Args)
		if err != nil {
			return nil, err
		}
		var count int32
		argv, err := syscall.CommandLineToArgv(line, &count)
		if err != nil {
			return nil, err
		}
		var args []string
		for _, arg := range unsafe.Slice((**uint16)(unsafe.Pointer(argv)), count)[1:] {
			var chars []uint16
			for ptr := arg; *ptr != 0; ptr = (*uint16)(unsafe.Add(unsafe.Pointer(ptr), 2)) {
				chars = append(chars, *ptr)
			}
			args = append(args, syscall.UTF16ToString(chars))
		}
		syscall.LocalFree(syscall.Handle(unsafe.Pointer(argv)))
		ps = append(ps, coreProcess{pid: row.ID, started: row.Born, exe: row.Path, args: args})
	}
	return ps, nil
}

func stopCore(p coreProcess) error {
	const queryLimitedInformation = 0x1000
	h, err := syscall.OpenProcess(syscall.PROCESS_TERMINATE|queryLimitedInformation|syscall.SYNCHRONIZE, false, uint32(p.pid))
	if err != nil {
		return err
	}
	defer syscall.CloseHandle(h)
	var born, exit, kernel, user syscall.Filetime
	if err = syscall.GetProcessTimes(h, &born, &exit, &kernel, &user); err != nil {
		return err
	}
	// CIM dates have microsecond resolution.
	ticks := int64(born.HighDateTime)<<32 | int64(born.LowDateTime)
	if ticks/10 != p.started/10 {
		return errors.New("进程标识已变化，拒绝终止")
	}
	if err = syscall.TerminateProcess(h, 1); err != nil {
		return err
	}
	result, err := syscall.WaitForSingleObject(h, 3000)
	if err != nil {
		return err
	}
	if result != syscall.WAIT_OBJECT_0 {
		return errors.New("等待内核退出超时")
	}
	return nil
}

func detectPlatformLabel(hasBox4 bool) string {
	return "windows"
}
