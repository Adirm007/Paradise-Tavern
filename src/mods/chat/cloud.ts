/** Read the official player's Windows media session. No account or audio stream passes through the plugin. */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { Refusal } from '../../core/refusal';

const command = z.enum(['current', 'launch', 'play', 'pause', 'toggle', 'next', 'previous']);
const schema = z.object({
  installed: z.boolean(), running: z.boolean(), session: z.boolean(), title: z.string(), artist: z.string(), album: z.string(),
  state: z.string(), controls: z.array(command),
  rootPid: z.number().int().nonnegative().optional().default(0),
  position: z.number().nonnegative().optional().default(0),
  duration: z.number().nonnegative().optional().default(0),
});
export type CloudState = z.infer<typeof schema>;
export type CloudCommand = z.infer<typeof command>;

// Commands are literal enum values read as lines. Deliberately never use the system's current session:
// a browser, a game or another player's window can be active at the same time.
const script = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]
$propsType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties,Windows.Media.Control,ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Length -eq 1 -and $_.IsGenericMethod -and $_.GetGenericArguments().Length -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1'
} | Select-Object -First 1
function Wait-MediaResult($task, $kind) {
  $asTask.MakeGenericMethod($kind).Invoke($null, @($task)).GetAwaiter().GetResult()
}
function Get-CloudRootPid {
  $procs = @(Get-CimInstance Win32_Process -Filter "Name='cloudmusic.exe'" -ErrorAction SilentlyContinue)
  if ($procs.Count -eq 0) { return 0 }
  $ids = @{}
  foreach ($p in $procs) { $ids[[int]$p.ProcessId] = $true }
  foreach ($p in $procs) {
    if (-not $ids.ContainsKey([int]$p.ParentProcessId)) { return [int]$p.ProcessId }
  }
  return [int]$procs[0].ProcessId
}
$script:cachedRootPid = 0
$script:cachedRootAt = [DateTime]::MinValue
function Read-CloudPlayer([string]$action) {
  $player = [Microsoft.Win32.Registry]::GetValue('HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\cloudmusic.exe', '', $null)
  if (!$player) { $player = [Microsoft.Win32.Registry]::GetValue('HKEY_CURRENT_USER\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\cloudmusic.exe', '', $null) }
  $installed = [bool]($player -and [IO.Path]::GetFileName($player) -ieq 'cloudmusic.exe' -and [IO.File]::Exists($player))
  if ($action -eq 'launch') {
    if (!$installed) { throw '没有找到网易云音乐桌面客户端，请先打开客户端。' }
    Start-Process -FilePath $player
  }
  $manager = Wait-MediaResult ($managerType::RequestAsync()) $managerType
  $session = $manager.GetSessions() | Where-Object { $_.SourceAppUserModelId -match '(^|[\\!/])cloudmusic\.exe$|^NetEase[. _-]CloudMusic([._!]|$)' } | Select-Object -First 1
  $running = [bool](Get-Process -Name cloudmusic -ErrorAction SilentlyContinue)
  if ($running) {
    if ($script:cachedRootPid -le 0 -or ([DateTime]::UtcNow - $script:cachedRootAt).TotalSeconds -ge 15) {
      $script:cachedRootPid = Get-CloudRootPid
      $script:cachedRootAt = [DateTime]::UtcNow
    }
  } else {
    $script:cachedRootPid = 0
  }
  $result = [ordered]@{
    installed=$installed; running=$running
    session=[bool]$session; title=''; artist=''; album=''; state=''; controls=@()
    rootPid=[int]$script:cachedRootPid; position=0; duration=0
  }
  if (!$session) {
    if ($action -notin 'current','launch') { throw '网易云音乐已断开，请先在客户端播放。' }
    return $result
  }
  $sent = switch ($action) {
    'play' { Wait-MediaResult ($session.TryPlayAsync()) ([bool]) }
    'pause' { Wait-MediaResult ($session.TryPauseAsync()) ([bool]) }
    'toggle' { Wait-MediaResult ($session.TryTogglePlayPauseAsync()) ([bool]) }
    'previous' { Wait-MediaResult ($session.TrySkipPreviousAsync()) ([bool]) }
    'next' { Wait-MediaResult ($session.TrySkipNextAsync()) ([bool]) }
    default { $true }
  }
  if (!$sent) { throw '网易云音乐没有接受这次播放控制，请在客户端检查播放状态。' }
  $info = $session.GetPlaybackInfo()
  $track = Wait-MediaResult ($session.TryGetMediaPropertiesAsync()) $propsType
  $result.title = [string]$track.Title
  $result.artist = [string]$track.Artist
  if (!$result.artist) { $result.artist = [string]$track.AlbumArtist }
  $result.album = [string]$track.AlbumTitle
  $result.state = [string]$info.PlaybackStatus
  try {
    $tl = $session.GetTimelineProperties()
    if ($tl) {
      $result.position = [math]::Max(0, [math]::Round($tl.Position.TotalSeconds, 1))
      $result.duration = [math]::Max(0, [math]::Round($tl.EndTime.TotalSeconds, 1))
    }
  } catch {}
  $buttons = $info.Controls
  if ($buttons.IsPlayEnabled) { $result.controls += 'play' }
  if ($buttons.IsPauseEnabled) { $result.controls += 'pause' }
  if ($buttons.IsPlayPauseToggleEnabled) { $result.controls += 'toggle' }
  if ($buttons.IsPreviousEnabled) { $result.controls += 'previous' }
  if ($buttons.IsNextEnabled) { $result.controls += 'next' }
  return $result
}
while ($null -ne ($action = [Console]::ReadLine())) {
  try { $value = Read-CloudPlayer $action } catch { $value = @{ problem=$_.Exception.Message } }
  [Console]::WriteLine(($value | ConvertTo-Json -Compress))
}
`;

function connect() {
  const shell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = spawn(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: 'pipe' });
  const queue: { resolve(data: CloudState): void; reject(reason: Error): void }[] = [];
  let problem = '';
  let idle: NodeJS.Timeout | undefined;
  const clear = () => {
    clearTimeout(idle);
    if (connection === request) connection = undefined;
    child.stdin.end();
  };
  const failed = (err: Error) => {
    clear();
    for (const row of queue.splice(0)) row.reject(err);
  };
  const request = (action: CloudCommand) => new Promise<CloudState>((resolve, reject) => {
    clearTimeout(idle);
    queue.push({ resolve, reject });
    child.stdin.write(action + '\n');
  });
  child.on('error', failed);
  child.stdin.on('error', failed);
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { problem += chunk; });
  child.once('close', (code) => failed(new Refusal(problem.trim() || '网易云音乐连接已关闭，退出码 ' + code)));
  createInterface({ input: child.stdout }).on('line', (line) => {
    const item = queue.shift();
    if (!item) return;
    try {
      const result = JSON.parse(line);
      if (result.problem) throw new Refusal(result.problem);
      item.resolve(schema.parse(result));
    } catch (e) { item.reject(e as Error); }
    // Close only an unused connection. No deadline on a pending request.
    if (!queue.length) idle = setTimeout(clear, 12_000).unref();
  });
  return request;
}

let connection: ReturnType<typeof connect> | undefined;
export function cloud(action: unknown) {
  const op = command.parse(action);
  if (process.platform !== 'win32') throw new Refusal('网易云客户端联动需要 Windows 的系统媒体控件');
  return (connection ??= connect())(op);
}
