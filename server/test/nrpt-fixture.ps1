# Run the production filter against an in-memory inventory only.
$ErrorActionPreference = 'Stop'
$PSModuleAutoLoadingPreference = 'None'
$marker = 'sb-edit:' + $env:SB_EDIT_DIR
$old = 'sing-box TUN DNS'
function New-Policy($name, $comment, $namespace, $servers) {
    [pscustomobject]@{Name=$name; Comment=$comment; Namespace=$namespace; NameServers=$servers}
}
$inventory = @(
    New-Policy 'exact' $marker '.example.org' '8.8.8.8'
    New-Policy 'wrong-case' $marker.ToUpperInvariant() '.' '10.8.0.2'
    New-Policy 'other' ($marker + '-other') '.' '10.8.0.2'
    New-Policy 'similar' ($marker + [char]173) '.' '10.8.0.2'
    New-Policy 'similar-old' ($old + [char]173) '.' '10.8.0.2'
    New-Policy 'similar-root' $old ('.' + [char]173) '10.8.0.2'
    New-Policy 'array-marker' @($marker) '.' '10.8.0.2'
    New-Policy 'no-marker' @() '.' '10.8.0.2'
    New-Policy 'dual' $old @('.') @('10.8.0.2','fdfe::3')
    New-Policy 'v4' $old '.' '172.19.0.2'
    New-Policy 'v6' $old '.' 'FDFE:0:0:0::2'
    New-Policy 'tailscale' 'Tailscale' '.' '100.100.100.100'
    New-Policy 'vpn' 'VPN' '.' '10.8.0.2'
    New-Policy 'wrong-namespace' $old '.ts.net' '10.8.0.2'
    New-Policy 'multiple' $old @('.', '.ts.net') '10.8.0.2'
    New-Policy 'mixed' $old '.' @('10.8.0.2','172.19.0.4')
    New-Policy 'foreign' $old '.' '192.168.2.2'
    New-Policy 'empty' $old '.' @()
    New-Policy 'malformed' $old '.' '10.8.0.2;'
    New-Policy 'mixed-list' $old '.' '10.8.0.2;8.8.8.8'
    New-Policy 'bad-ip' $old '.' '10.8.0.002'
    New-Policy 'wrong-family' $old '.' '192.168.1.2'
    New-Policy 'protected-prefix' $old '.' '9.9.9.1'
    New-Policy 'v6-outside' $old '.' 'fdfe::4'
    New-Policy 'ts4' $old '.' '100.100.100.100'
    New-Policy 'ts6' $old '.' 'FD7A:115C:A1E0:0::53'
    New-Policy 'cf' $old '.' '1.1.1.1'
    New-Policy 'google' $old '.' '8.8.8.8'
    New-Policy 'ali' $old '.' '223.5.5.5'
)
$removed = @()
function Get-DnsClientNrptRule {
    foreach ($item in $inventory) { if ($item.Name -notin $script:removed) { $item } }
}
function Remove-DnsClientNrptRule([string]$Name, [switch]$Force) {
    if (!$Force) { throw 'Expected -Force' }
    $script:removed += $Name
    $Name
}
function Clear-DnsClientCache {}
