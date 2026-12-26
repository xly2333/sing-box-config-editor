# Run Invoke-Filter with in-memory replacements for every process command.
$ErrorActionPreference = 'Stop'
Import-Module Microsoft.PowerShell.Utility
$PSModuleAutoLoadingPreference = 'None'
$started = [DateTime]::UtcNow
$exe = $env:SB_EDIT_EXE
$dir = $env:SB_EDIT_DIR
$suffix = [char]173
$livePath = $exe
$liveTime = $started
$line = '"{0}" run -D "{1}" -c "configs\second name.json"' -f $exe, $dir

function New-Candidate($id, $cmd, $path = $exe) {
    [pscustomobject]@{ProcessId=$id; CommandLine=$cmd; ExecutablePath=$path; CreationDate=$started}
}
function Get-CimInstance($class, $Filter) { $script:items }
function Get-Process($Id) {
    $handle = [pscustomobject]@{Id=$Id; Path=$livePath; StartTime=$liveTime}
    $handle | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value { param($ms) return $ms -eq 5000 }
    return $handle
}
function Stop-Process($InputObject, [switch]$Force) {
    if (!$Force) { throw 'Missing force flag' }
    $script:stopped += $InputObject.Id
}
function Assert-Selection($label, $list, $expected) {
    $script:items = @($list)
    $script:stopped = @()
    $outcome = 'refused'
    try { $outcome = (Invoke-Filter).ToString() } catch { $problem = $_.Exception.Message }
    if ($outcome -cne $expected) { throw "$label returned $outcome ($problem)" }
    $wanted = if ($expected -eq 'True') { '101' } else { '' }
    if (($script:stopped -join ',') -cne $wanted) { throw "$label unexpected termination" }
}
$own = New-Candidate 101 $line
$env:SB_EDIT_EXE = [IO.Path]::Combine([IO.Path]::GetDirectoryName($exe), 'sub\..', [IO.Path]::GetFileName($exe))
Assert-Selection 'normalized executable' @($own) 'True'
$env:SB_EDIT_EXE = $exe
$other = New-Candidate 102 ($line.Replace('second name', 'another'))
Assert-Selection 'empty' @() 'False'
Assert-Selection 'selected' @($other, $own) 'True'
Assert-Selection 'absolute' (New-Candidate 101 ('core run --config="' + $env:SB_EDIT_CONFIG + '"')) 'True'
Assert-Selection 'case' (New-Candidate 101 ($line.Replace('second', 'SECOND')) $exe.ToUpperInvariant()) 'True'
Assert-Selection 'other config' $other 'refused'
Assert-Selection 'duplicate' @($own, (New-Candidate 102 $line)) 'refused'
Assert-Selection 'ambiguous' @($own, (New-Candidate 102 ($line + ' -c config.json'))) 'refused'
Assert-Selection 'end of options' (New-Candidate 101 ($line.Replace(' -c ', ' -- -c '))) 'refused'
Assert-Selection 'unbalanced quotes' (New-Candidate 101 ($line + '"')) 'refused'
Assert-Selection 'unknown' @($own, (New-Candidate 102 $line '')) 'refused'
Assert-Selection 'config directory' (New-Candidate 101 ($line + ' -C configs')) 'refused'
Assert-Selection 'exe' (New-Candidate 101 $line ($exe + $suffix)) 'refused'
Assert-Selection 'dir' (New-Candidate 101 ($line.Replace($dir, $dir + $suffix))) 'refused'
Assert-Selection 'config' (New-Candidate 101 ($line.Replace('second', 'second' + $suffix))) 'refused'
$livePath = $exe + $suffix
Assert-Selection 'changed path' $own 'refused'
$livePath = $exe
$liveTime = $started.AddSeconds(1)
Assert-Selection 'PID reused' $own 'refused'
'PASS'
