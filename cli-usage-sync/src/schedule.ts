import { fileURLToPath } from 'node:url';

const ps = (value: string) => `'${value.replaceAll("'", "''")}'`;
const systemd = (value: string) => JSON.stringify(value.replaceAll('%', '%%'));

export function schedule(directory: string) {
  const cli = fileURLToPath(new URL('./cli.ts', import.meta.url)), node = process.execPath;
  const script = `$env:SUBPULSE_CLI_SYNC_HOME=${ps(directory)}; & ${ps(node)} ${ps(cli)} daemon --interval-minutes 30; exit $LASTEXITCODE`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const task = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers>
    <LogonTrigger><Enabled>true</Enabled><UserId>__OWNER_SID__</UserId></LogonTrigger>
  </Triggers>
  <Principals><Principal id="Owner"><UserId>__OWNER_SID__</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>8</Priority>
  </Settings>
  <Actions Context="Owner"><Exec><Command>powershell.exe</Command><Arguments>-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ${encoded}</Arguments></Exec></Actions>
</Task>`;
  return {
    windows_schtasks_powershell: `$taskXml = @'
${task}
'@
$taskFile = [IO.Path]::GetTempFileName()
try {
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  Set-Content -LiteralPath $taskFile -Value ($taskXml.Replace('__OWNER_SID__', $sid)) -Encoding Unicode
  schtasks.exe /Create /F /TN SubPulse-CLI-Usage /XML "$taskFile"
} finally { Remove-Item -LiteralPath $taskFile }`,
    linux_systemd_service: `[Service]
Type=simple
Nice=10
Restart=on-failure
RestartSec=10
Environment=${systemd(`SUBPULSE_CLI_SYNC_HOME=${directory}`)}
ExecStart=${systemd(node.replaceAll('$', '$$'))} ${systemd(cli.replaceAll('$', '$$'))} daemon --interval-minutes 30
[Install]
WantedBy=default.target`,
    linux_systemd_enable: 'systemctl --user daemon-reload && systemctl --user enable --now subpulse-cli-usage.service',
  };
}
