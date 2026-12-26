# Collect the whole inventory before requesting a process handle or stopping it.
$exe = [IO.Path]::GetFullPath($env:SB_EDIT_EXE)
$dir = [IO.Path]::GetFullPath($env:SB_EDIT_DIR).TrimEnd('\')
$target = if ($env:SB_EDIT_CONFIG) { [IO.Path]::GetFullPath($env:SB_EDIT_CONFIG) } else { '' }
$stop = $env:SB_EDIT_STOP -eq '1'
$comparison = [System.StringComparison]::OrdinalIgnoreCase
$name = [IO.Path]::GetFileName($exe)
if ($name -notmatch '^[\w.-]+$') { throw 'Invalid file name' }

function Get-RunConfig([string]$line) {
    if (!$line) { throw 'Missing command line' }
    if ([regex]::Matches($line, '"').Count % 2) { throw 'Unbalanced quotes' }
    $parts = @([regex]::Matches($line, '(?:[^\s"]+|"[^"]*")+') | ForEach-Object { $_.Value.Replace('"', '') })
    $run = $false
    $wd = $null
    $cfg = $null
    for ($i = 1; $i -lt $parts.Count; $i++) {
        if ($parts[$i].Equals('--')) { throw 'Ambiguous positional arguments' }
        $pair = $parts[$i] -split '=', 2
        $key = $pair[0]
        if ($key.Equals('run')) { $run = $true; continue }
        if ($key.Equals('-C') -or $key.Equals('--config-directory')) { throw 'Config directory' }
        $directory = $key.Equals('-D') -or $key.Equals('--directory')
        if (!$directory -and !$key.Equals('-c') -and !$key.Equals('--config')) {
            if ($key -cmatch '^-[cCD].') { throw 'Ambiguous option' }
            continue
        }
        if ($pair.Count -eq 2) { $value = $pair[1] }
        else { $i++; $value = $parts[$i] }
        if (!$value -or $value.StartsWith('-')) { throw 'Missing argument' }
        if ($directory) {
            if ($wd) { throw 'Multiple workspaces' }
            $wd = $value
        } else {
            if ($cfg) { throw 'Multiple configs' }
            $cfg = $value
        }
    }
    if (!$run) { return }
    $absolute = '^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)'
    if ($wd) {
        if ($wd -notmatch $absolute) { throw 'Relative directory' }
        if (![string]::Equals([IO.Path]::GetFullPath($wd).TrimEnd('\'), $dir, $comparison)) { return }
    }
    if (!$cfg) { $cfg = 'config.json' }
    if ($cfg -notmatch $absolute) {
        if (!$wd -or [IO.Path]::IsPathRooted($cfg)) { throw 'Unknown workspace' }
        $cfg = [IO.Path]::Combine($dir + '\', $cfg)
    }
    $full = [IO.Path]::GetFullPath($cfg)
    if (!$full.StartsWith($dir + '\', $comparison)) { return }
    return $full
}

$inventory = @(Get-CimInstance Win32_Process -Filter "Name='$name'")
$candidates = @(foreach ($p in $inventory) {
    if (!$p.ExecutablePath) { throw 'Unknown owner' }
    if (![string]::Equals([IO.Path]::GetFullPath($p.ExecutablePath), $exe, $comparison)) { continue }
    $config = Get-RunConfig $p.CommandLine
    if (!$config) { continue }
    if ($target -and ![string]::Equals($config, $target, $comparison)) { continue }
    $p
})
if ($stop) {
    if ($candidates.Count -gt 1) { throw 'Multiple matching processes' }
    if (!$candidates.Count -and $inventory.Count) { throw 'No matching process' }
    if ($candidates.Count) {
        $p = $candidates[0]
        $proc = Get-Process -Id $p.ProcessId
        if (![string]::Equals([IO.Path]::GetFullPath($proc.Path), $exe, $comparison) -or !$p.CreationDate -or
            [Math]::Abs(($proc.StartTime - $p.CreationDate).TotalMilliseconds) -gt 1) {
            throw 'Process changed'
        }
        Stop-Process -InputObject $proc -Force
        if (!$proc.WaitForExit(5000)) { throw 'Stop timeout' }
    }
}
Write-Output ($candidates.Count -gt 0)
