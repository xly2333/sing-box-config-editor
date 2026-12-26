# Shared by the Go executable and Node portable server. No workspace text is code.
$ErrorActionPreference = 'Stop'
if (!$env:SB_EDIT_DIR) { throw 'Missing workspace' }
$owner = 'sb-edit:' + $env:SB_EDIT_DIR
$protectedDns = @(
    '100.100.100.100', 'fd7a:115c:a1e0::53',
    '1.1.1.1', '1.0.0.1', '8.8.8.8', '8.8.4.4', '9.9.9.9', '149.112.112.112',
    '223.5.5.5', '223.6.6.6', '119.29.29.29', '114.114.114.114', '114.114.115.115',
    '2606:4700:4700::1111', '2606:4700:4700::1001', '2001:4860:4860::8888',
    '2001:4860:4860::8844', '2400:3200::1', '2400:3200:baba::1', '2402:4e00::'
)

function ConvertTo-TunAddress([string]$text) {
    # IPAddress.TryParse alone accepts abbreviated, octal and integer IPv4.
    if ($text -notmatch '^(?:(?:0|[1-9][0-9]{0,2})\.){3}(?:0|[1-9][0-9]{0,2})\z' -and
        $text -notmatch '^[0-9a-f]*:[0-9a-f:]+\z') { return }
    $ip = $null
    if (![Net.IPAddress]::TryParse($text, [ref]$ip) -or $ip.IsIPv4MappedToIPv6) { return }
    if ($ip.ToString() -in $protectedDns) { return }
    return $ip
}

$networks = @(foreach ($cidr in ($env:SB_EDIT_TUN -split ',')) {
    if ($cidr -notmatch '^([0-9a-f:.]+)/([1-9][0-9]{0,2})\z') { continue }
    $bits = [int]$Matches[2]
    $ip = ConvertTo-TunAddress $Matches[1]
    if (!$ip) { continue }
    $bytes = $ip.GetAddressBytes()
    if ($bits -le 8 * $bytes.Length) { @{ Bytes = $bytes; Bits = $bits } }
})

function Test-TunServer([string]$text) {
    $ip = ConvertTo-TunAddress $text
    if (!$ip) { return $false }
    $bytes = $ip.GetAddressBytes()
    foreach ($net in $networks) {
        if ($bytes.Length -ne $net.Bytes.Length) { continue }
        $left = $net.Bits
        for ($i = 0; $left -gt 0; $i++) {
            $shift = [Math]::Max(0, 8 - $left)
            if (($bytes[$i] -shr $shift) -ne ($net.Bytes[$i] -shr $shift)) { break }
            $left -= 8
        }
        if ($left -le 0) { return $true }
    }
    return $false
}

function Test-OwnedRule($rule) {
    # PowerShell -ceq still ignores some Unicode characters. Verify ordinal
    # equality as well and never coerce a missing or array-valued comment.
    if ($rule.Comment -isnot [string]) { return $false }
    if ($rule.Comment -ceq $owner) { return $rule.Comment.Equals($owner) }
    if (!$rule.Comment.Equals('sing-box TUN DNS') -or !$networks.Count) { return $false }
    $ns = @($rule.Namespace)
    $servers = @($rule.NameServers)
    if ($ns.Count -ne 1 -or $ns[0] -isnot [string] -or !$ns[0].Equals('.') -or !$servers.Count) { return $false }
    foreach ($server in $servers) {
        if ($server -isnot [string]) { return $false }
        foreach ($value in ($server -split '[,;]')) {
            if (!(Test-TunServer $value.Trim())) { return $false }
        }
    }
    return $true
}

function Get-OwnedRules {
    Get-DnsClientNrptRule | Where-Object { Test-OwnedRule $_ }
}
foreach ($rule in @(Get-OwnedRules)) {
    Remove-DnsClientNrptRule -Name $rule.Name -Force
}
if (Get-OwnedRules) { throw 'NRPT cleanup failed' }
