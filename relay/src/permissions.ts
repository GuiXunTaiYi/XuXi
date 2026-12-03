import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function filePermissions(file: string) {
  const data = [dirname(file), file, `${file}-wal`, `${file}-shm`];
  if (process.platform !== 'win32') return data.every(path => {
    if (!existsSync(path)) return true;
    const stat = lstatSync(path);
    return !stat.isSymbolicLink() && (stat.mode & 0o077) === 0 && stat.uid === process.getuid?.();
  }) ? 'owner_only' : 'too_open_or_wrong_owner';
  const script = `$ErrorActionPreference='Stop'
$paths=ConvertFrom-Json $env:SUBPULSE_ACL_PATHS
$self=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$trusted=@($self,'S-1-5-18','S-1-5-32-544')
foreach($path in $paths) {
  if (!(Test-Path -LiteralPath $path)) { continue }
  $acl=if ([IO.Directory]::Exists($path)) { [IO.Directory]::GetAccessControl($path) } else { [IO.File]::GetAccessControl($path) }
  if ($trusted -notcontains $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value) { exit 2 }
  foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -eq 'Allow' -and $trusted -notcontains $rule.IdentityReference.Value) { exit 2 }
  }
}`;
  const result = spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { env: { ...process.env, SUBPULSE_ACL_PATHS: JSON.stringify(data) }, windowsHide: true, stdio: 'ignore', timeout: 8_000 });
  return result.status === 0 ? 'owner_and_system' : result.status === 2 ? 'too_open_or_wrong_owner' : 'acl_unavailable';
}
