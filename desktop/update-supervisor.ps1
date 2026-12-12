# Unelevated, installed coordinator. The candidate directory is input to the
# installer. No program or script in that directory supervises its own update.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Installer,
  [Parameter(Mandatory)][string]$Build,
  [Parameter(Mandatory)][string]$InstallHome,
  [Parameter(Mandatory)][string]$Exe,
  [Parameter(Mandatory)][string]$State,
  [Parameter(Mandatory)][string]$BuildId,
  [Parameter(Mandatory)][guid]$AttemptId,
  [Parameter(Mandatory)][int]$AppPid,
  [string]$ExpectedManifest,
  [string]$ExpectedManifestHash,
  [switch]$CurrentUser,
  [string]$ProfileHome,
  [string]$PreviousApp,
  # The app starts this script as an ordinary child, which Windows ends with
  # the app. -Relay starts the independent copy that does the work and leaves.
  [switch]$Relay,
  [int]$BootstrapPid
)
$ErrorActionPreference='Stop'
$bound=$PSBoundParameters
$expectedAttempt=$AttemptId.ToString()
$activeProgram=Join-Path $InstallHome 'App'
$activeExe=Join-Path $activeProgram 'Exomina.exe'
function Read-Record([string]$file) {
  try { return [IO.File]::ReadAllText($file) | ConvertFrom-Json } catch { return $null }
}
function Read-State([string]$name) { return Read-Record (Join-Path $State $name) }
function Matches($record) { return $record -and $record.attemptId -eq $expectedAttempt -and $record.buildId -ceq $BuildId }
function Alive([int]$number) { return $number -gt 0 -and $null -ne (Get-Process -Id $number -ErrorAction SilentlyContinue) }
function Write-State([string]$name,$value) {
  $file=Join-Path $State $name
  $temporary=$file+'.'+$expectedAttempt+'.supervisor.tmp'
  [IO.File]::WriteAllText($temporary,($value|ConvertTo-Json -Depth 5 -Compress),[Text.UTF8Encoding]::new($false))
  Move-Item -LiteralPath $temporary -Destination $file -Force
}
function Finish([string]$status,[string]$message) {
  $pending=Read-State 'pending-update.json'
  if($pending -and -not (Matches $pending)){return}
  $at=[DateTime]::UtcNow.ToString('o')
  Write-State 'last-update.json' @{attemptId=$expectedAttempt;buildId=$BuildId;status=$status;message=$message;finishedAt=$at}
  Write-State 'update-watcher.json' @{attemptId=$expectedAttempt;buildId=$BuildId;pid=$PID;installerPid=0;phase=$status;updatedAt=$at}
  if(Matches (Read-State 'pending-update.json')){Remove-Item -LiteralPath (Join-Path $State 'pending-update.json') -ErrorAction SilentlyContinue}
}
function Open-Program([string]$file) {
  if(-not [IO.File]::Exists($file)){throw 'The executable is missing.'}
  Start-Process -FilePath $file -WorkingDirectory $InstallHome
}
function Handoff-Arguments([string]$script,[object[]]$first) {
  $list=@('-NoProfile','-NonInteractive','-File',('"'+$script+'"'))+$first
  foreach($key in $bound.Keys){
    if($key -eq 'Relay'){continue}
    if($key -eq 'CurrentUser'){if($CurrentUser){$list+='-CurrentUser'};continue}
    $value=[string]$bound[$key]
    if($value.Contains('"') -or $value.EndsWith('\')){throw 'Invalid update handoff argument.'}
    $list+=@('-'+$key,('"'+$value+'"'))
  }
  return $list
}
function Read-HelperHash([string]$file) {
  $algorithm=[Security.Cryptography.SHA256]::Create()
  try {
    $stream=[IO.File]::OpenRead($file)
    try { return [Convert]::ToBase64String($algorithm.ComputeHash($stream)) } finally { $stream.Dispose() }
  } finally { $algorithm.Dispose() }
}
function Read-Verdict($control) {
  $v=Read-State 'update-activation.json'
  if((Matches $v) -and $v.schema -eq 1 -and $v.token -ceq $control.token -and $v.status -in @('healthy','rolled-back','recovery-failed')){return $v}
}
function Finish-Startup($control) {
  if(-not (Matches $control) -or $control.monitored -ne $true -or $control.token -cnotmatch '^[a-f0-9]{32}$' -or $control.pid -le 0){throw 'The installer did not establish startup recovery.'}
  $reopen=Read-State 'update-reopen.json'
  $stamp=Read-Record (Join-Path $activeProgram 'exomina.build.json')
  if(-not (Matches $reopen) -and -not (Read-Verdict $control) -and $stamp.id -ceq $BuildId){
    # The installer completed but the runner exited before recording a launch.
    try { Open-Program $activeExe } catch { Write-Warning $_.Exception.Message }
  }
  Write-State 'update-watcher.json' @{attemptId=$expectedAttempt;buildId=$BuildId;pid=$PID;installerPid=$control.pid;phase='verifying-startup';updatedAt=[DateTime]::UtcNow.ToString('o')}
  $deadline=[DateTime]::UtcNow.AddMinutes(4)
  while(-not (Read-Verdict $control) -and (Alive $control.pid) -and [DateTime]::UtcNow -lt $deadline){Start-Sleep -Milliseconds 250}
  $verdict=Read-Verdict $control
  if($verdict.status -eq 'healthy'){Finish 'installed' '';return}
  if($verdict.status -eq 'rolled-back'){
    $message=[string]$verdict.message
    try { Open-Program $activeExe } catch { $message+=' The restored program could not reopen automatically.' }
    Finish 'rolled-back' $message
    return
  }
  # An installer may still be renaming App. Never race it to open another copy.
  if($verdict.status -eq 'recovery-failed'){
    $deadline=[DateTime]::UtcNow.AddSeconds(10)
    while((Alive $control.pid) -and [DateTime]::UtcNow -lt $deadline){Start-Sleep -Milliseconds 250}
  }
  if(Alive $control.pid){throw 'The startup helper has not finished. The previous program was kept.'}
  $previous=[IO.Path]::GetFullPath([string]$control.previous).TrimEnd('\')
  if([IO.Path]::GetDirectoryName($previous) -ine [IO.Path]::GetFullPath($InstallHome).TrimEnd('\') -or [IO.Path]::GetFileName($previous) -cnotmatch '^App\.previous-[a-f0-9]{32}$'){throw 'Invalid recovery program path.'}
  $stamp=Read-Record (Join-Path $activeProgram 'exomina.build.json')
  if($stamp.id -and $stamp.id -cne $BuildId){
    # A completed rollback can precede its verdict write. Only reopen the
    # exact pre-handoff installation when its previous directory was consumed.
    if($stamp.id -ceq $originalBuild -and -not [IO.Directory]::Exists($previous)){
      Open-Program $activeExe
      Finish 'recovery-opened' 'The original program reopened after the update stopped during rollback.'
      return
    }
    throw 'The active program changed during recovery. Check the Start menu recovery entry.'
  }
  # The canonical App directory was exchanged. Its original helper moved
  # with the rollback copy. A supervisor launched from Recovery is still in place.
  $fallback=$installedFallback
  if([string]::Equals([IO.Path]::GetFullPath($Exe),[IO.Path]::GetFullPath($activeExe),[StringComparison]::OrdinalIgnoreCase)){
    $fallback=Join-Path $previous 'resources\app.asar.unpacked\desktop\update-fallback.ps1'
  }
  if((Read-HelperHash $fallback) -cne $installedFallbackHash){throw 'The recovery helper changed after the update started.'}
  # The helper's existing contract returns the readiness token on stdout.
  $ready=& $systemPowerShell -NoProfile -NonInteractive -File $fallback -InstallHome $InstallHome -Previous $previous -BuildId $BuildId -CreatedAt $control.createdAt
  if($LASTEXITCODE -ne 0 -or $ready -isnot [string] -or $ready -cne 'previous-program-ready'){throw 'The recovery program could not be verified.'}
  Open-Program (Join-Path $previous 'Exomina.exe')
  Finish 'recovery-opened' 'The previous program reopened after the update failed its startup check.'
}

try {
  # Running from the state folder releases directory handles before activation.
  Set-Location -LiteralPath $State
  [Environment]::CurrentDirectory=$State
  $systemPowerShell=Join-Path $PSHOME 'powershell.exe'
  if($Relay){
    Start-Process -FilePath $systemPowerShell -ArgumentList (Handoff-Arguments $PSCommandPath @('-BootstrapPid',$PID)) -WorkingDirectory $State -WindowStyle Hidden
    exit 0
  }
  $installedFallback=Join-Path $PSScriptRoot 'update-fallback.ps1'
  $installedFallbackHash=Read-HelperHash $installedFallback
  $originalBuild=(Read-Record (Join-Path $activeProgram 'exomina.build.json')).id
  if(-not $originalBuild -and $PreviousApp){$originalBuild=(Read-Record (Join-Path $PreviousApp 'exomina.build.json')).id}
  $runner=Join-Path $PSScriptRoot 'update-runner.ps1'
  $arguments=Handoff-Arguments $runner @('-LauncherPid',$PID)
  $process=Start-Process -FilePath $systemPowerShell -ArgumentList $arguments -WorkingDirectory $State -WindowStyle Hidden -PassThru
  $process.WaitForExit()
  $watcher=Read-State 'update-watcher.json'
  $result=Read-State 'last-update.json'
  if((Matches $result) -and (Matches $watcher) -and $watcher.phase -eq $result.status -and $result.status -in @('installed','failed','declined','rolled-back','recovery-opened')){return}
  # If the runner failed while its installer was still working, allow it to
  # finish before reading the report or opening any program.
  foreach($record in @((Read-State 'install-progress.json'),$watcher)){
    if(Matches $record){while(Alive $record.installerPid){Start-Sleep -Milliseconds 500}}
  }
  $report=Read-State 'install-report.json'
  if((Matches $report) -and $report.ok -eq $true -and $report.programCleanup.monitored -eq $true){Finish-Startup $report.programCleanup;return}
  if(Alive $AppPid){throw 'The update handoff ended before the app closed.'}
  $reopen=Read-State 'update-reopen.json'
  $message=if((Matches $report) -and $report.error){[string]$report.error}else{'The installer did not confirm a healthy startup.'}
  if(-not (Matches $reopen)){Open-Program $Exe}
  Finish 'failed' $message
} catch {
  Finish 'failed' ($_.Exception.Message+' Open Exomina Recovery from the Start menu if needed.')
  exit 1
}
