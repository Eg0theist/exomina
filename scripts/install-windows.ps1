<#
  Installs (or updates) Exomina into one self-contained folder, by default
  C:\Program Files\Exomina:
    App\        program files (protected install, or current-user Programs folder)
    Private\    encrypted chats, memory and account sign-ins (EFS; owner + SYSTEM only)
    Workspace\  default project folder
    Source\     optional copy of the project source (owner may modify)

  Protected installations run elevated. -CurrentUser is restricted to the
  owner's dedicated local Programs directory and keeps the existing profile.
  Private data is copied in EFS raw mode with its owner and ACLs,
  never decrypted, and existing private data at the destination is never
  overwritten. The source of a migration is left untouched.

  Update the program only:
    powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1
  First install, moving data from Documents\Exomina and the source tree:
    ... -MigrateFrom "$env:USERPROFILE\Documents\Exomina" -SourceFrom "<project folder>"
#>
param(
  [string]$InstallHome = (Join-Path $env:ProgramFiles 'Exomina'),
  [string]$Build = (Join-Path $PSScriptRoot '..\release\win-unpacked'),
  [string]$MigrateFrom = '',
  [string]$SourceFrom = '',
  [string]$Owner = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value,
  [string]$Report = '',
  [int]$UpdateLauncherPid = 0,
  [string]$AttemptId = '',
  [string]$BuildId = '',
  [switch]$CleanupAfterLaunch,
  [switch]$RollbackOnStartupFailure,
  [string]$CleanupState = '',
  [string]$CleanupToken = '',
  [string]$KeepPrevious = '',
  [int]$CleanupTimeoutSeconds = 180,
  [string]$ExpectedManifest = '',
  [string]$ExpectedManifestHash = '',
  [switch]$CurrentUser,
  [string]$ProfileHome = '',
  [string]$PreviousApp = ''
)
$ErrorActionPreference = 'Stop'
function Use-WindowsPowerShellModules {
  # A module path inherited from PowerShell 7 (for example when Exomina itself was
  # started from pwsh) points Windows PowerShell at modules it cannot load, so
  # Get-Acl and Set-Acl fail. Use only Windows PowerShell's own module folders.
  if ($PSVersionTable.PSEdition -ne 'Desktop') { return }
  $env:PSModulePath = @((Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'WindowsPowerShell\Modules'), (Join-Path $env:ProgramFiles 'WindowsPowerShell\Modules'), (Join-Path $PSHOME 'Modules')) -join ';'
}
Use-WindowsPowerShellModules
$summary = [ordered]@{ attemptId = $AttemptId; buildId = $BuildId; installerPid = $PID; installHome = $null; app = $null; migrated = @(); source = $null; shortcut = $null }
$script:progressPhase = 'starting'
$script:verifiedFiles = 0
$script:totalFiles = 0
$script:lastProgressWrite = [DateTime]::MinValue
function Fail([string]$message) { throw [System.InvalidOperationException]::new($message) }
function Write-InstallProgress([string]$phase, [int]$verified = $script:verifiedFiles, [int]$total = $script:totalFiles, [switch]$Force) {
  $script:progressPhase = $phase
  $script:verifiedFiles = $verified
  $script:totalFiles = $total
  if (-not $Report) { return }
  $now = [DateTime]::UtcNow
  if (-not $Force -and ($now - $script:lastProgressWrite).TotalSeconds -lt 1) { return }
  $progress = Join-Path ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($Report))) 'install-progress.json'
  $temporary = $progress + ".$PID.tmp"
  $value = [ordered]@{ attemptId = $AttemptId; buildId = $BuildId; installerPid = $PID; phase = $phase; verifiedFiles = $verified; totalFiles = $total; updatedAt = $now.ToString('o') }
  try {
    [IO.File]::WriteAllText($temporary, ($value | ConvertTo-Json -Compress), [Text.UTF8Encoding]::new($false))
    if ([IO.File]::Exists($progress)) { [IO.File]::Replace($temporary, $progress, [NullString]::Value) }
    else { [IO.File]::Move($temporary, $progress) }
    $script:lastProgressWrite = $now
  } catch {
    # Progress is advisory; an unreadable status file must not change activation.
  }
}
function Assert-ApplicationStopped {
  # Script scope on purpose: no caller's local may stop this exempting the
  # running update helper (0.7.77's seed did, through dynamic scoping).
  if (Get-Process -Name Exomina -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $script:UpdateLauncherPid }) { Fail 'Quit Exomina (including from the tray) before installing.' }
}
function Get-ProgramHash([string]$file, [Security.Cryptography.HashAlgorithm]$hasher) {
  $stream = [IO.FileStream]::new($file, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read, 65536, [IO.FileOptions]::SequentialScan)
  try { return [Convert]::ToBase64String($hasher.ComputeHash($stream)) }
  finally { $stream.Dispose() }
}
function Get-ProgramFiles([string]$directory, [switch]$ExcludeRuntimeLog) {
  $runtimeLog = Join-Path ([IO.Path]::GetFullPath($directory).TrimEnd('\')) 'debug.log'
  $pending = [Collections.Generic.Stack[string]]::new()
  $pending.Push($directory)
  while ($pending.Count) {
    foreach ($entry in Get-ChildItem -LiteralPath $pending.Pop() -Force) {
      # Check the directory entry before descending; never enumerate through a link.
      if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { Fail 'The build contains linked files or folders.' }
      if ($entry.PSIsContainer) { $pending.Push($entry.FullName) }
      elseif ($ExcludeRuntimeLog -and [string]::Equals($entry.FullName, $runtimeLog, [StringComparison]::OrdinalIgnoreCase)) { continue }
      else { $entry }
    }
  }
}
function Assert-ExpectedBuild([string]$directory, [string]$expectedBuild) {
  if (-not $expectedBuild) { return }
  $stampFile = Join-Path $directory 'exomina.build.json'
  if ((Get-Item -LiteralPath $stampFile -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { Fail 'The build identity file must not be a link.' }
  try { $stamp = [IO.File]::ReadAllText($stampFile) | ConvertFrom-Json }
  catch { Fail 'The build identity could not be read.' }
  if (-not ($stamp.id -is [string]) -or -not [string]::Equals($stamp.id, $expectedBuild, [StringComparison]::Ordinal)) { Fail "The build changed during this update attempt; expected $expectedBuild." }
}
function Copy-Tree([string]$from, [string]$to, [string[]]$extra) {
  $arguments = @($from, $to) + $extra + @('/R:1', '/W:1', '/NFL', '/NDL', '/NP', '/NJH', '/NJS')
  $details = @(& (Join-Path $env:SystemRoot 'System32\robocopy.exe') @arguments)
  $copyExit = $LASTEXITCODE
  if ($copyExit -ge 8) { Fail ("Copying $from failed (robocopy exit $copyExit). " + (($details | Select-Object -Last 20) -join [Environment]::NewLine)) }
}

function Assert-PlainDirectory([string]$directory) {
  $cursor = [IO.Path]::GetFullPath($directory)
  while ($cursor) {
    if (Test-Path -LiteralPath $cursor) {
      if ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { Fail "Linked installation folder is not allowed: $cursor" }
    }
    $parent = [IO.Path]::GetDirectoryName($cursor)
    if ($parent -eq $cursor) { break }; $cursor = $parent
  }
}

function Get-CurrentUserProgramHome([string]$profile, [string]$local = $env:LOCALAPPDATA) {
  if (-not $profile -or -not $local -or -not [IO.Path]::IsPathRooted($profile) -or -not [IO.Path]::IsPathRooted($local)) { Fail 'Windows could not locate the current-user update folder.' }
  $identity = [IO.Path]::GetFullPath($profile).TrimEnd('\','/').Replace('\','/').ToLowerInvariant()
  $hash = [Security.Cryptography.SHA256]::Create()
  try { $key = ([BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($identity)))).Replace('-','').ToLowerInvariant().Substring(0,16) }
  finally { $hash.Dispose() }
  return Join-Path $local ('Programs\Exomina\' + $key)
}
function Assert-ProfileBinding([string]$directory, [string]$profile) {
  Assert-PlainDirectory $directory
  $marker = Join-Path $directory 'exomina.paths.json'
  if ((Get-Item -LiteralPath $marker -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { Fail 'Linked profile location file.' }
  $binding = [IO.File]::ReadAllText($marker) | ConvertFrom-Json
  if (-not ($binding.home -is [string]) -or -not $binding.home.Trim()) { Fail 'The existing profile location is invalid.' }
  $bindingPath = if ([IO.Path]::IsPathRooted($binding.home)) { $binding.home } else { Join-Path $directory $binding.home }
  $resolved = [IO.Path]::GetFullPath($bindingPath).TrimEnd('\')
  if (-not [string]::Equals($resolved,[IO.Path]::GetFullPath($profile).TrimEnd('\'),[StringComparison]::OrdinalIgnoreCase)) { Fail 'The current-user program belongs to another profile.' }
}
function Assert-InstallMode {
  if (-not $CurrentUser) {
    $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Fail 'This protected installation requires Windows administrator approval.' }
    return
  }
  $target = [IO.Path]::GetFullPath($InstallHome).TrimEnd('\')
  if (-not [string]::Equals($target,(Get-CurrentUserProgramHome $ProfileHome).TrimEnd('\'),[StringComparison]::OrdinalIgnoreCase)) { Fail 'Current-user updates can only use their dedicated local Programs folder.' }
  if ($MigrateFrom -or $SourceFrom -or $Owner -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { Fail 'Current-user updates cannot migrate private data, change ownership or copy Source.' }
  Assert-PlainDirectory $target; Assert-PlainDirectory $ProfileHome
  # A program folder that lost its location file is damaged; it fails the
  # inventory check below and is never treated as a working program.
  if (Test-Path -LiteralPath (Join-Path $target 'App\exomina.paths.json')) { Assert-ProfileBinding (Join-Path $target 'App') $ProfileHome }
}
function Set-DamagedProgramAside {
  # Protection software can remove files from the main program, for example
  # Exomina.exe, while Exomina Recovery keeps working from its verified copy.
  # An update started from that copy moves the damaged folder aside for review,
  # never deleting it, and Initialize-CurrentUserProgram then rebuilds the
  # rollback from the verified copy before the new build is activated.
  if (-not $CurrentUser -or $UpdateLauncherPid -le 0 -or -not $PreviousApp) { return $null }
  $installRoot = [IO.Path]::GetFullPath($InstallHome).TrimEnd('\')
  $app = Join-Path $installRoot 'App'
  if (-not (Test-Path -LiteralPath $app)) { return $null }
  $recovery = [IO.Path]::GetFullPath($PreviousApp).TrimEnd('\')
  # Only a recovery sibling qualifies. The running main program is never moved.
  if ([IO.Path]::GetDirectoryName($recovery) -ne $installRoot -or [IO.Path]::GetFileName($recovery) -notmatch '^App\.previous-[a-f0-9]{32}$') { return $null }
  if (Test-ProgramInventory $app) { return $null }
  Assert-ProfileBinding $recovery $ProfileHome
  if (-not (Test-ProgramInventory $recovery)) { Fail 'Neither the installed program nor its recovery copy could be verified. The update was not activated.' }
  $aside = Join-Path $installRoot ('App.damaged-' + [Guid]::NewGuid().ToString('N'))
  Assert-PlainDirectory $aside
  Assert-ApplicationStopped
  Move-ProgramDirectory $app $aside
  return $aside
}
function Initialize-CurrentUserProgram {
  if (-not $CurrentUser -or (Test-Path -LiteralPath (Join-Path $InstallHome 'App'))) { return }
  # Seed a verified rollback copy. The original protected installation is kept.
  $parent = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($PreviousApp).TrimEnd('\'))
  $fromProfile = [string]::Equals($parent,[IO.Path]::GetFullPath($ProfileHome).TrimEnd('\'),[StringComparison]::OrdinalIgnoreCase)
  $fromUserProgram = [string]::Equals($parent,[IO.Path]::GetFullPath($InstallHome).TrimEnd('\'),[StringComparison]::OrdinalIgnoreCase)
  if ((-not $fromProfile -and -not $fromUserProgram) -or [IO.Path]::GetFileName($PreviousApp) -notmatch '^App(\.previous-[a-f0-9]{32})?$') { Fail 'The previous installed program is outside its profile installation.' }
  Assert-ProfileBinding $PreviousApp $ProfileHome
  if (-not (Test-ProgramInventory $PreviousApp)) { Fail 'The previous program could not be verified for current-user recovery.' }
  # The seed installs the previous build unmonitored and without the update's
  # receipt. Pass that explicitly: assigning locals named like the script
  # parameters would leak into every function Install-Program calls.
  $seedBuild = (Read-CleanupJson (Join-Path $PreviousApp 'exomina.build.json')).id
  $null = Install-Program $PreviousApp $InstallHome $seedBuild '' '' 0
}

function Set-ProgramShortcut([string]$link, [string]$target, [string]$installRoot, [string]$description) {
  if (-not [IO.File]::Exists($target)) { Fail 'Cannot publish a shortcut to an unavailable program.' }
  $shell=New-Object -ComObject WScript.Shell
  if ([IO.File]::Exists($link)) {
    $current=$shell.CreateShortcut($link)
    if ($current.TargetPath -ieq $target -and $current.WorkingDirectory -ieq $installRoot -and -not $current.Arguments) { return $link }
  }
  # Build a complete shortcut before publishing it. A failed Save or Replace
  # leaves the user's previous entry in place.
  $temporary=Join-Path ([IO.Path]::GetDirectoryName($link)) ('Exomina-'+[Guid]::NewGuid().ToString('N')+'.lnk')
  try {
    $next=$shell.CreateShortcut($temporary)
    $next.TargetPath=$target; $next.WorkingDirectory=$installRoot
    $next.Description=$description; $next.IconLocation="$target,0"
    $next.Save()
    if ([IO.File]::Exists($link)) { [IO.File]::Replace($temporary,$link,[NullString]::Value) }
    else { [IO.File]::Move($temporary,$link) }
  } finally { if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) } }
  return $link
}
function New-ProgramRecoveryShortcut([string]$installRoot, [string]$previous, [string]$programs = [Environment]::GetFolderPath('Programs')) {
  return Set-ProgramShortcut (Join-Path $programs 'Exomina Recovery.lnk') (Join-Path $previous 'Exomina.exe') $installRoot 'Open the previous Exomina program after a failed update'
}

function Install-Program(
  [string]$from, [string]$installRoot,
  [Parameter(Mandatory)][AllowEmptyString()][string]$expectedBuild,
  [Parameter(Mandatory)][AllowEmptyString()][string]$expectedReceipt,
  [Parameter(Mandatory)][AllowEmptyString()][string]$expectedReceiptHash,
  [Parameter(Mandatory)][int]$launcherPid) {
  # Every per-install value is a required parameter, so a caller cannot get an
  # unchecked, unmonitored install by omission. Do not read the script's
  # $BuildId, $ExpectedManifest* or $UpdateLauncherPid here (see the seed).
  $installRoot = [IO.Path]::GetFullPath($installRoot).TrimEnd('\')
  $from = [IO.Path]::GetFullPath($from).TrimEnd('\')
  $app = Join-Path $installRoot 'App'
  Assert-PlainDirectory $installRoot
  Assert-PlainDirectory $from
  # Release an inherited App working-directory handle before activation.
  Set-Location -LiteralPath $installRoot
  [Environment]::CurrentDirectory = $installRoot
  if ($from -eq $app -or $from.StartsWith($app + '\', [StringComparison]::OrdinalIgnoreCase)) { Fail 'The build must be outside the installed App folder.' }
  foreach ($required in @('Exomina.exe', 'resources\app.asar', 'exomina.build.json')) {
    if (-not (Test-Path -LiteralPath (Join-Path $from $required) -PathType Leaf)) { Fail "The build is incomplete: $required is missing." }
  }
  # Chromium can create and hold this root log open even in the updater's Node
  # process. It is runtime output, never a release asset. Nested logs still count.
  $programFiles = @(Get-ProgramFiles $from -ExcludeRuntimeLog)
  $expectedFiles = $null
  if ($expectedReceipt) {
    Assert-PlainDirectory ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($expectedReceipt)))
    if ((Get-Item -LiteralPath $expectedReceipt -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { Fail 'Linked package receipt.' }
    # Hash and parse the same bytes from this user-owned receipt.
    $receiptBytes = [IO.File]::ReadAllBytes($expectedReceipt)
    $receiptHasher = [Security.Cryptography.SHA256]::Create()
    try { $receiptHash = ([BitConverter]::ToString($receiptHasher.ComputeHash($receiptBytes))).Replace('-','').ToLowerInvariant() }
    finally { $receiptHasher.Dispose() }
    if ($expectedReceiptHash -notmatch '^[a-f0-9]{64}$' -or $receiptHash -cne $expectedReceiptHash) { Fail 'The approved package receipt changed.' }
    $receipt = [Text.Encoding]::UTF8.GetString($receiptBytes) | ConvertFrom-Json
    if ($receipt.format -ne 1) { Fail 'The approved package inventory changed.' }
    $expectedFiles = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($entry in $receipt.files) {
      if ($entry.path -match '(^/|\\|:|(^|/)\.\.?(/|$))' -or $entry.sha256 -notmatch '^[a-f0-9]{64}$' -or $expectedFiles.ContainsKey($entry.path)) { Fail 'Invalid approved package path.' }
      $expectedFiles.Add($entry.path,$entry)
    }
    # Accept old receipts containing this runtime file, while validating every
    # receipt entry and rejecting any other unexpected or duplicate path.
    $null = $expectedFiles.Remove('debug.log')
    if ($expectedFiles.Count -ne $programFiles.Count) { Fail 'The approved package inventory changed.' }
  }
  Assert-ExpectedBuild $from $expectedBuild
  # An in-app update must have a complete, verified rollback copy before the
  # working program is moved. A fresh-profile smoke test cannot prove that the
  # new build can open an existing profile.
  if ($launcherPid -gt 0 -and (Test-Path -LiteralPath $app) -and -not (Test-ProgramInventory $app)) { Fail 'The current program could not be verified for automatic recovery. The update was not activated.' }
  if ($launcherPid -gt 0 -and -not (Test-Path -LiteralPath (Join-Path $from 'resources\app.asar.unpacked\scripts\install-windows.ps1') -PathType Leaf)) { Fail 'The new program is missing its startup recovery helper.' }
  $tag = [Guid]::NewGuid().ToString('N')
  $next = Join-Path $installRoot "App.next-$tag"
  $previous = Join-Path $installRoot "App.previous-$tag"
  # These siblings are program-only directories. Private, Source and Workspace
  # are never moved or mirrored. Keep failed staging for diagnosis.
  foreach ($target in @($app, $next, $previous)) {
    if ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($target)) -ne $installRoot) { Fail 'The program destination escaped the installation folder.' }
    Assert-PlainDirectory $target
  }
  $null = New-Item -ItemType Directory -Path $next
  if (Test-Path -LiteralPath $app) { Set-Acl -LiteralPath $next -AclObject (Get-Acl -LiteralPath $app) }
  # Verify every program file before activation, including provider binaries.
  # Reject links rather than following a staged package outside its folder.
  Write-InstallProgress 'copying' 0 $programFiles.Count -Force
  Copy-Tree $from $next @('/E', '/COPY:DAT', '/DCOPY:DAT', '/XJ', '/XF', (Join-Path $from 'debug.log'))
  $count = 0
  $inventory = [Collections.Generic.List[object]]::new()
  Write-InstallProgress 'verifying' 0 $programFiles.Count -Force
  $hasher = [Security.Cryptography.SHA256]::Create()
  try {
    foreach ($file in $programFiles) {
      $relative = $file.FullName.Substring($from.Length + 1)
      $copy = Join-Path $next $relative
      if (-not (Test-Path -LiteralPath $copy -PathType Leaf)) { Fail "The staged program is missing $relative." }
      if ((Get-Item -LiteralPath $copy -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { Fail "The staged program contains a linked file: $relative." }
      $sourceHash = Get-ProgramHash $file.FullName $hasher
      if ($expectedFiles) {
        $key = $relative.Replace('\','/')
        if (-not $expectedFiles.ContainsKey($key)) { Fail "Unapproved package file: $relative" }
        $expected = $expectedFiles[$key]
        $hex = ([BitConverter]::ToString([Convert]::FromBase64String($sourceHash))).Replace('-','').ToLowerInvariant()
        if ($expected.size -ne $file.Length -or $expected.sha256 -cne $hex) { Fail "The checked package changed before installation: $relative" }
      }
      if ($sourceHash -cne (Get-ProgramHash $copy $hasher)) { Fail "Copy verification failed for $relative." }
      if ($relative -ne 'exomina.program.json' -and $relative -ne 'exomina.paths.json') { $inventory.Add(@{path=$relative;length=$file.Length;sha256=$sourceHash}) }
      $count++
      Write-InstallProgress 'verifying' $count $programFiles.Count
    }
  } finally {
    $hasher.Dispose()
  }
  # Copying must not adopt files added after the source enumeration, or links
  # introduced while robocopy was running. This also inspects the excluded log.
  $stagedFiles = @(Get-ProgramFiles $next)
  $programPaths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($file in $programFiles) { $null = $programPaths.Add($file.FullName.Substring($from.Length + 1)) }
  if ($stagedFiles.Count -ne $programPaths.Count) { Fail 'The staged program file inventory changed.' }
  foreach ($file in $stagedFiles) {
    if (-not $programPaths.Contains($file.FullName.Substring($next.Length + 1))) { Fail 'The staged program file inventory changed.' }
  }
  Assert-ExpectedBuild $from $expectedBuild
  Assert-ExpectedBuild $next $expectedBuild
  # Installation identity belongs to this machine, not to the build package.
  $paths = '{"home": ".."}'
  $marker = Join-Path $app 'exomina.paths.json'
  if (Test-Path -LiteralPath $marker) {
    if ((Get-Item -LiteralPath $marker -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { Fail 'The profile location file must not be a link.' }
    $paths = [IO.File]::ReadAllText($marker)
    $identity = $paths | ConvertFrom-Json
    if (-not ($identity.home -is [string]) -or [string]::IsNullOrWhiteSpace($identity.home)) { Fail 'The existing profile location is invalid.' }
  }
  if ($CurrentUser) { $paths = @{home=[IO.Path]::GetFullPath($ProfileHome)} | ConvertTo-Json -Compress }
  [IO.File]::WriteAllText((Join-Path $next 'exomina.paths.json'), $paths, [Text.UTF8Encoding]::new($false))
  # This admin-owned manifest proves which files belong to this program copy.
  # Unrecognized older installations remain available for a separate audit.
  $hasher = [Security.Cryptography.SHA256]::Create()
  try { $profileMarker = Get-Item -LiteralPath (Join-Path $next 'exomina.paths.json'); $inventory.Add(@{path='exomina.paths.json';length=$profileMarker.Length;sha256=(Get-ProgramHash $profileMarker.FullName $hasher)}) }
  finally { $hasher.Dispose() }
  $directories = @(Get-ChildItem -LiteralPath $next -Directory -Recurse -Force | ForEach-Object { $_.FullName.Substring($next.Length + 1) })
  $stamp = [IO.File]::ReadAllText((Join-Path $next 'exomina.build.json')) | ConvertFrom-Json
  $manifest = @{schema=1;buildId=$stamp.id;createdAt=[DateTime]::UtcNow.ToString('o');files=@($inventory.ToArray());directories=$directories}
  [IO.File]::WriteAllText((Join-Path $next 'exomina.program.json'), ($manifest | ConvertTo-Json -Depth 5 -Compress), [Text.UTF8Encoding]::new($false))
  Write-InstallProgress 'activating' $count $programFiles.Count -Force
  # A manually reopened app can acquire locks while a large build is verified.
  # Check again just before moving the working installation.
  Assert-ApplicationStopped
  # Same-volume directory renames must be atomic. Move-Item can move child
  # entries individually, leaving a split installation when a file is locked.
  $moved = $false
  try {
    if (Test-Path -LiteralPath $app) {
      Move-ProgramDirectory $app $previous; $moved = $true
      if ($launcherPid -gt 0) { $null=New-ProgramRecoveryShortcut $installRoot $previous }
    }
    Move-ProgramDirectory $next $app
  } catch {
    $activationError = $_.Exception.Message
    if ($moved -and -not (Test-Path -LiteralPath $app)) {
      try { Move-ProgramDirectory $previous $app }
      catch { Fail "Update activation failed ($activationError). Restore the previous program from $previous. Rollback failed: $($_.Exception.Message)" }
      if ($launcherPid -gt 0) { Repair-RestoredShortcut $installRoot $previous }
    }
    Fail "Update activation failed; the previous program was kept. $activationError"
  }
  return [ordered]@{ app = (Join-Path $app 'Exomina.exe'); previous = $(if ($moved) { $previous } else { $null }); verifiedFiles = $count }
}

function Move-ProgramDirectory([string]$from, [string]$to, [int]$TimeoutMilliseconds = 15000) {
  $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMilliseconds)
  while ($true) {
    try { [IO.Directory]::Move($from, $to); return }
    catch {
      $native = $_.Exception
      while ($native.InnerException) { $native = $native.InnerException }
      $code = $native.HResult -band 0xffff
      if ($code -notin @(5,32,33) -or [DateTime]::UtcNow -ge $deadline) {
        Fail ("Cannot activate program directory '$from' as '$to'. Close programs using this folder and retry. " + $native.Message)
      }
      Start-Sleep -Milliseconds 250
    }
  }
}

function Read-CleanupJson([string]$file) {
  try {
    Assert-PlainDirectory ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($file)))
    if ((Get-Item -LiteralPath $file -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { return $null }
    return [IO.File]::ReadAllText($file) | ConvertFrom-Json
  } catch { return $null }
}
function Write-CleanupJson([string]$file, $value) {
  $temporary = $file + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
  $stream = $null
  try {
    # CreateNew rejects an existing attacker-controlled file/link in user state.
    $stream = [IO.FileStream]::new($temporary, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes(($value | ConvertTo-Json -Depth 6 -Compress))
    $stream.Write($bytes,0,$bytes.Length); $stream.Dispose(); $stream=$null
    if ([IO.File]::Exists($file)) { [IO.File]::Replace($temporary, $file, [NullString]::Value) }
    else { [IO.File]::Move($temporary, $file) }
  } finally { if ($stream) { $stream.Dispose() }; if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) } }
}
function Test-CleanupRelativePath([string]$value, [string]$directory) {
  if (-not $value -or [IO.Path]::IsPathRooted($value) -or $value -match '(^|[\\/])\.\.?([\\/]|$)' -or $value.Contains(':')) { return $false }
  $resolved = [IO.Path]::GetFullPath((Join-Path $directory $value))
  return $resolved.StartsWith($directory + '\', [StringComparison]::OrdinalIgnoreCase)
}
function Test-ProgramInventory([string]$directory, $approvedInventory = $null) {
  Assert-PlainDirectory $directory
  $manifest = if ($approvedInventory) { $approvedInventory } else { Read-CleanupJson (Join-Path $directory 'exomina.program.json') }
  $stamp = Read-CleanupJson (Join-Path $directory 'exomina.build.json')
  if ($manifest.schema -ne 1 -or -not $manifest.files -or $manifest.buildId -ne $stamp.id) { return $false }
  foreach ($name in @('Private','Workspace','Source','data','accounts','attachments','saves')) { if (Test-Path -LiteralPath (Join-Path $directory $name)) { return $false } }
  $expected = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($item in $manifest.files) {
    if (-not (Test-CleanupRelativePath $item.path $directory) -or $item.path -eq 'exomina.program.json' -or $expected.ContainsKey($item.path) -or $item.length -lt 0 -or $item.sha256 -notmatch '^[A-Za-z0-9+/]{43}=$') { return $false }
    $expected.Add($item.path, $item)
  }
  # Older releases recorded the mutable root log in their program inventory.
  $null = $expected.Remove('debug.log')
  foreach ($required in @('Exomina.exe','resources\app.asar','exomina.build.json','exomina.paths.json')) { if (-not $expected.ContainsKey($required)) { return $false } }
  # Enumerate without following any link before reading or hashing descendants.
  $files = @(Get-ProgramFiles $directory -ExcludeRuntimeLog | Where-Object { $_.Name -ne 'exomina.program.json' -or $_.DirectoryName -ne $directory })
  if ($files.Count -ne $expected.Count) { return $false }
  $hasher = [Security.Cryptography.SHA256]::Create()
  try {
    foreach ($file in $files) {
      $relative = $file.FullName.Substring($directory.Length + 1)
      if (-not $expected.ContainsKey($relative) -or $file.Length -ne $expected[$relative].length -or (Get-ProgramHash $file.FullName $hasher) -cne $expected[$relative].sha256) { return $false }
    }
  } finally { $hasher.Dispose() }
  $expectedDirs = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($relative in $manifest.directories) { if (-not (Test-CleanupRelativePath $relative $directory) -or -not $expectedDirs.Add($relative)) { return $false } }
  $actualDirs = @(Get-ChildItem -LiteralPath $directory -Directory -Recurse -Force)
  if ($actualDirs.Count -ne $expectedDirs.Count) { return $false }
  foreach ($entry in $actualDirs) { if (-not $expectedDirs.Contains($entry.FullName.Substring($directory.Length + 1))) { return $false } }
  return $true
}
function Register-AuditedProgramCopy([string]$installRoot, [string]$directory, $approvedInventory) {
  # Explicit one-time bootstrap only. The updater never adopts unknown folders.
  # Its caller supplies and pins an independently audited complete inventory.
  $installRoot=[IO.Path]::GetFullPath($installRoot).TrimEnd('\');$directory=[IO.Path]::GetFullPath($directory).TrimEnd('\')
  Assert-PlainDirectory $installRoot
  $name=[IO.Path]::GetFileName($directory)
  if ([IO.Path]::GetDirectoryName($directory) -ne $installRoot -or ($name -ne 'App' -and $name -notmatch '^App\.previous-[a-f0-9]{32}$')) { throw 'The audited program copy is not an allowed installation sibling.' }
  if (-not $approvedInventory -or -not (Test-ProgramInventory $directory $approvedInventory)) { throw 'The program copy no longer matches its approved complete inventory.' }
  Write-CleanupJson (Join-Path $directory 'exomina.program.json') $approvedInventory
  if (-not (Test-ProgramInventory $directory)) { throw 'The registered program inventory could not be verified.' }
}
function Test-ProgramCopyInUse([string]$directory) {
  $programNames = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $files = @(Get-ProgramFiles $directory)
  foreach ($file in $files) { if ($file.Extension -eq '.exe') { $null=$programNames.Add($file.Name) } }
  # Interpreter processes may run code from this copy while their executable
  # lives elsewhere. Never persist or print their command lines.
  foreach ($process in Get-CimInstance Win32_Process -ErrorAction Stop) {
    if (($process.ExecutablePath -and $process.ExecutablePath.StartsWith($directory + '\', [StringComparison]::OrdinalIgnoreCase)) -or ($process.CommandLine -and $process.CommandLine.IndexOf($directory,[StringComparison]::OrdinalIgnoreCase) -ge 0)) { return $true }
    $relevantHost=$process.Name -match '^(Exomina|electron|node|python(?:w|[0-9.]*)?|pwsh|powershell|cmd|codex|claude|grok|kimi|copilot|gemini)(?:\.exe)?$'
    if (($relevantHost -and -not $process.CommandLine) -or ($programNames.Contains($process.Name) -and -not $process.ExecutablePath)) { throw 'A relevant running program could not be inspected; this copy was kept.' }
  }
  # A loaded module or shared data handle can be absent from command lines.
  # Check that every file can be opened exclusively before deleting any file.
  foreach ($file in $files) {
    try { $stream = [IO.FileStream]::new($file.FullName,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None); $stream.Dispose() }
    catch { return $true }
  }
  return $false
}
function Test-CleanupHealth([string]$installRoot, [string]$state, [string]$token, [string]$expectedBuild) {
  $challenge = Read-CleanupJson (Join-Path $state 'program-cleanup-pending.json')
  $health = Read-CleanupJson (Join-Path $state 'program-cleanup-health.json')
  $stamp = Read-CleanupJson (Join-Path $installRoot 'App\exomina.build.json')
  if ($challenge.token -ne $token -or $challenge.buildId -ne $expectedBuild -or $health.token -ne $token -or $health.buildId -ne $expectedBuild -or $stamp.id -ne $expectedBuild -or $health.ready -ne $true) { return $false }
  try {
    $now = [DateTime]::UtcNow; $expiry = [DateTime]::Parse($challenge.expiresAt).ToUniversalTime(); $ready = [DateTime]::Parse($health.readyAt).ToUniversalTime(); $created = [DateTime]::Parse($challenge.createdAt).ToUniversalTime()
    if ($now -gt $expiry -or $ready -lt $created -or $ready -gt $now -or $now - $ready -gt [TimeSpan]::FromSeconds(3) -or $now - $created -gt [TimeSpan]::FromMinutes(5)) { return $false }
    foreach ($processId in @($health.pid,$health.rendererPid)) {
      if (-not $processId -or [int]$processId -le 0) { return $false }
      $application = Get-Process -Id ([int]$processId) -ErrorAction Stop
      if (-not [string]::Equals([IO.Path]::GetFullPath($application.Path), (Join-Path $installRoot 'App\Exomina.exe'), [StringComparison]::OrdinalIgnoreCase) -or $application.StartTime.ToUniversalTime() -lt $created.AddSeconds(-2)) { return $false }
    }
    return $true
  } catch { return $false }
}
function Remove-ObsoleteProgramCopies([string]$installRoot, [string]$protectedPrevious, [string]$protectedBuild, [string]$expectedBuild, [scriptblock]$healthCheck) {
  $installRoot = [IO.Path]::GetFullPath($installRoot).TrimEnd('\')
  Assert-PlainDirectory $installRoot
  $result = [ordered]@{deleted=@();skipped=@();errors=@();bytes=0}
  if (-not (& $healthCheck)) { throw 'The updated app has not confirmed a successful startup.' }
  Assert-PlainDirectory (Join-Path $installRoot 'App')
  $current = Read-CleanupJson (Join-Path $installRoot 'App\exomina.build.json')
  if ($current.id -ne $expectedBuild) { throw 'The installed build changed before cleanup.' }
  $currentDate = [DateTime]::MinValue
  if (-not [DateTime]::TryParse($current.builtAt, [ref]$currentDate)) { throw 'The installed build has no valid date; older copies were kept.' }
  foreach ($entry in Get-ChildItem -LiteralPath $installRoot -Directory -Force) {
    if ($entry.Name -notmatch '^App\.(previous|next)-[a-f0-9]{32}$') { continue }
    $directory = [IO.Path]::GetFullPath($entry.FullName).TrimEnd('\')
    # Every recursive delete is an exact validated sibling, never a computed child
    # of Source, Workspace, Private, the current App or an update package.
    if ([IO.Path]::GetDirectoryName($directory) -ne $installRoot) { throw 'A cleanup target escaped the installation folder.' }
    if ($directory -eq $protectedPrevious -or (-not $protectedPrevious -and $entry.Name.StartsWith('App.previous-')) -or ($protectedBuild -and ($protectedBuild -eq $directory -or $protectedBuild.StartsWith($directory + '\', [StringComparison]::OrdinalIgnoreCase)))) { $result.skipped += @{path=$directory;reason='rollback or active package'}; continue }
    try {
      Assert-PlainDirectory $directory
      $stamp = Read-CleanupJson (Join-Path $directory 'exomina.build.json'); $candidateDate = [DateTime]::MinValue
      if (-not [DateTime]::TryParse($stamp.builtAt, [ref]$candidateDate) -or $candidateDate.ToUniversalTime() -ge $currentDate.ToUniversalTime() -or -not (Test-ProgramInventory $directory)) { $result.skipped += @{path=$directory;reason='unrecognized, changed or newer program copy'}; continue }
      if (Test-ProgramCopyInUse $directory) { $result.skipped += @{path=$directory;reason='program copy is in use'}; continue }
      if (-not (& $healthCheck) -or (Read-CleanupJson (Join-Path $installRoot 'App\exomina.build.json')).id -ne $expectedBuild) { throw 'Update startup confirmation changed during cleanup.' }
      Assert-PlainDirectory $directory
      $bytes = (@(Get-ProgramFiles $directory) | Measure-Object -Property Length -Sum).Sum
      Remove-Item -LiteralPath $directory -Recurse -Force
      if (Test-Path -LiteralPath $directory) { throw 'The obsolete program copy still exists after cleanup.' }
      $result.deleted += $directory; $result.bytes += $bytes
    } catch { $result.errors += @{path=$directory;message=$_.Exception.Message} }
  }
  return $result
}
function Update-ShortcutsForRemovedCopies([string]$installRoot, [string[]]$removed, [string[]]$folders = @([Environment]::GetFolderPath('Programs'), (Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'))) {
  # A Start menu entry or taskbar pin that opened a program copy removed by this
  # cleanup (for example a pin to a recovery copy) opens the active program
  # instead. The installer manages the recovery entry, so it is left alone.
  $installRoot = [IO.Path]::GetFullPath($installRoot).TrimEnd('\')
  $active = Join-Path $installRoot 'App\Exomina.exe'
  $removed = @($removed | Where-Object { $_ } | ForEach-Object { [IO.Path]::GetFullPath($_).TrimEnd('\') })
  if (-not $removed.Count -or -not [IO.File]::Exists($active)) { return @() }
  $shell = New-Object -ComObject WScript.Shell; $updated = @()
  foreach ($folder in $folders) {
    if (-not $folder -or -not [IO.Directory]::Exists($folder)) { continue }
    foreach ($file in [IO.Directory]::GetFiles($folder, '*.lnk')) {
      if ([IO.Path]::GetFileName($file) -ieq 'Exomina Recovery.lnk') { continue }
      try {
        $link = $shell.CreateShortcut($file); $target = [string]$link.TargetPath
        if (-not $target -or [IO.Path]::GetFileName($target) -ine 'Exomina.exe') { continue }
        $copy = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($target)).TrimEnd('\')
        if ($removed -notcontains $copy -or [IO.File]::Exists($target)) { continue }
        $link.TargetPath = $active; $link.WorkingDirectory = $installRoot; $link.IconLocation = "$active,0"
        $link.Save(); $updated += $file
      } catch { }
    }
  }
  return $updated
}
function Start-ProgramCleanup([string]$installRoot, [string]$previous, [string]$protectedBuild) {
  if (-not $Report) { return @{status='deferred';reason='No update state directory was supplied.'} }
  $state = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($Report)); Assert-PlainDirectory $state
  $stamp = Read-CleanupJson (Join-Path $installRoot 'App\exomina.build.json')
  if ($stamp.id -notmatch '^[\w-]{8,64}$') { throw 'The installed build identity is invalid.' }
  $token = [Guid]::NewGuid().ToString('N'); $created = [DateTime]::UtcNow
  Write-CleanupJson (Join-Path $state 'program-cleanup-pending.json') @{schema=1;token=$token;buildId=$stamp.id;attemptId=$AttemptId;createdAt=$created.ToString('o');expiresAt=$created.AddSeconds($CleanupTimeoutSeconds).ToString('o')}
  $helper = Join-Path $installRoot 'App\resources\app.asar.unpacked\scripts\install-windows.ps1'
  if (-not (Test-Path -LiteralPath $helper -PathType Leaf)) { throw 'The installed program cleanup helper is missing.' }
  $arguments = @('-NoProfile','-NonInteractive','-WindowStyle','Hidden','-File',('"'+$helper+'"'),'-CleanupAfterLaunch','-InstallHome',('"'+$installRoot+'"'),'-Build',('"'+$protectedBuild+'"'),'-BuildId',$stamp.id,'-CleanupState',('"'+$state+'"'),'-CleanupToken',$token,'-CleanupTimeoutSeconds',$CleanupTimeoutSeconds)
  if ($CurrentUser) { $arguments += @('-CurrentUser','-ProfileHome',('"'+$ProfileHome+'"')) }
  if ($previous) { $arguments += @('-KeepPrevious',('"'+$previous+'"')) }
  $monitored = $UpdateLauncherPid -gt 0 -and [bool]$previous
  if ($monitored) { $arguments += @('-RollbackOnStartupFailure','-AttemptId',$AttemptId) }
  $helperProcess = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $arguments -WindowStyle Hidden -PassThru
  return @{status='awaiting-startup';pid=$helperProcess.Id;buildId=$stamp.id;token=$token;attemptId=$AttemptId;monitored=$monitored;previous=$previous;createdAt=$created.ToString('o')}
}

function Restore-PreviousProgram([string]$installRoot, [string]$previous, [string]$expectedBuild, [DateTime]$created) {
  $installRoot=[IO.Path]::GetFullPath($installRoot).TrimEnd('\')
  $previous=[IO.Path]::GetFullPath($previous).TrimEnd('\')
  $app=Join-Path $installRoot 'App'
  # Never move profile directories, arbitrary recovery paths, or another build.
  if ([IO.Path]::GetDirectoryName($previous) -ne $installRoot -or [IO.Path]::GetFileName($previous) -notmatch '^App\.previous-[a-f0-9]{32}$') { Fail 'Invalid automatic recovery program path.' }
  Assert-PlainDirectory $installRoot; Assert-PlainDirectory $previous; Assert-PlainDirectory $app
  if ((Read-CleanupJson (Join-Path $app 'exomina.build.json')).id -ne $expectedBuild) { Fail 'The active program changed; automatic recovery was stopped.' }
  if (-not (Test-ProgramInventory $previous)) { Fail 'The previous program inventory changed; both program copies were preserved.' }
  $previousStamp=Read-CleanupJson (Join-Path $previous 'exomina.build.json')
  if ([IO.File]::ReadAllText((Join-Path $previous 'exomina.paths.json')) -cne [IO.File]::ReadAllText((Join-Path $app 'exomina.paths.json'))) { Fail 'The profile binding changed; automatic recovery was stopped.' }
  # Only stop this attempt's new program, including its renderer. Never kill by
  # executable name, by a user-supplied PID, or by command-line substring.
  $targetPrefix=$app+'\'
  $processes=@(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($targetPrefix,[StringComparison]::OrdinalIgnoreCase)})
  foreach ($entry in $processes) {
    $process=Get-Process -Id $entry.ProcessId -ErrorAction SilentlyContinue
    if (-not $process) { continue }
    try { $image=$process.Path; $started=$process.StartTime.ToUniversalTime() }
    catch { if (-not (Get-Process -Id $entry.ProcessId -ErrorAction SilentlyContinue)) { continue }; throw }
    if (-not [string]::Equals($image,$entry.ExecutablePath,[StringComparison]::OrdinalIgnoreCase) -or $started -lt $created.AddSeconds(-2)) { Fail 'A different application instance is using the program; both copies were preserved.' }
    Stop-Process -InputObject $process -Force -ErrorAction Stop
    if (-not $process.WaitForExit(10000)) { Fail 'The failed program did not stop; both copies were preserved.' }
  }
  if (Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($targetPrefix,[StringComparison]::OrdinalIgnoreCase)}) { Fail 'A program is still using the new installation; both copies were preserved.' }
  # Move the failed program aside for diagnosis, and atomically restore the
  # previous program at the normal shortcut. There is no recursive deletion.
  $failed=Join-Path $installRoot ('App.failed-'+[Guid]::NewGuid().ToString('N'))
  Assert-PlainDirectory $failed
  Move-ProgramDirectory $app $failed
  try { Move-ProgramDirectory $previous $app }
  catch { $failure=$_.Exception.Message; Move-ProgramDirectory $failed $app; Fail ('Automatic recovery could not activate the previous program. '+$failure) }
  Repair-RestoredShortcut $installRoot $previous
  return @{status='rolled-back';restoredBuildId=$previousStamp.id;failedProgram=$failed}
}

function Repair-RestoredShortcut([string]$installRoot, [string]$previous, [string]$programs = [Environment]::GetFolderPath('Programs')) {
  $link=Join-Path $programs 'Exomina Recovery.lnk'
  try {
    if (-not [IO.File]::Exists($link)) { return }
    $current=(New-Object -ComObject WScript.Shell).CreateShortcut($link)
    if ($current.TargetPath -ieq (Join-Path $previous 'Exomina.exe') -and $current.WorkingDirectory -ieq $installRoot) {
      $null=New-ProgramRecoveryShortcut $installRoot (Join-Path $installRoot 'App') $programs
    }
  } catch { Write-Warning ('The program was restored at its normal path. The recovery shortcut could not be updated: '+$_.Exception.Message) }
}

function Write-ActivationResult([string]$state, [string]$token, [string]$status, [string]$message = '', $recovery = $null) {
  Write-CleanupJson (Join-Path $state 'update-activation.json') @{schema=1;attemptId=$AttemptId;buildId=$BuildId;token=$token;status=$status;message=$message;recovery=$recovery;finishedAt=[DateTime]::UtcNow.ToString('o')}
}
function Invoke-ProgramCleanupAfterLaunch {
  $installRoot = [IO.Path]::GetFullPath($InstallHome).TrimEnd('\'); $state = [IO.Path]::GetFullPath($CleanupState).TrimEnd('\')
  Assert-PlainDirectory $installRoot; Assert-PlainDirectory $state
  if ($CleanupToken -notmatch '^[a-f0-9]{32}$' -or $BuildId -notmatch '^[\w-]{8,64}$' -or $CleanupTimeoutSeconds -lt 1 -or $CleanupTimeoutSeconds -gt 180) { throw 'Invalid program cleanup handoff.' }
  if ($KeepPrevious) {
    $KeepPrevious = [IO.Path]::GetFullPath($KeepPrevious).TrimEnd('\')
    if ([IO.Path]::GetDirectoryName($KeepPrevious) -ne $installRoot -or [IO.Path]::GetFileName($KeepPrevious) -notmatch '^App\.previous-[a-f0-9]{32}$') { throw 'Invalid protected rollback path.' }
  }
  if ($RollbackOnStartupFailure -and (-not $KeepPrevious -or $AttemptId -notmatch '^[a-f0-9-]{36}$')) { throw 'Invalid automatic startup recovery handoff.' }
  $protectedBuild = [IO.Path]::GetFullPath($Build).TrimEnd('\')
  $outcome = [ordered]@{buildId=$BuildId;status='skipped';reason='The updated app did not confirm a successful startup.';finishedAt=$null;cleanup=$null}
  $deadline = [DateTime]::UtcNow.AddSeconds($CleanupTimeoutSeconds)
  while ([DateTime]::UtcNow -lt $deadline) {
    $pending = Read-CleanupJson (Join-Path $state 'program-cleanup-pending.json')
    if ($pending.token -ne $CleanupToken -or ($RollbackOnStartupFailure -and ($pending.attemptId -ne $AttemptId -or $pending.buildId -ne $BuildId))) { $outcome.reason='A newer cleanup handoff replaced this one.'; break }
    $healthy=$false;try { $healthy=Test-CleanupHealth $installRoot $state $CleanupToken $BuildId } catch {}
    if ($healthy) {
      # A short healthy interval catches an immediate process exit after the page loads.
      Start-Sleep -Seconds 3
      $healthy=$false;try { $healthy=Test-CleanupHealth $installRoot $state $CleanupToken $BuildId } catch {}
      if ($healthy) {
        if ($RollbackOnStartupFailure) { Write-ActivationResult $state $CleanupToken 'healthy' }
        $healthCheck = { Test-CleanupHealth $installRoot $state $CleanupToken $BuildId }
        $outcome.cleanup = Remove-ObsoleteProgramCopies $installRoot $KeepPrevious $protectedBuild $BuildId $healthCheck
        try { $outcome.cleanup.shortcuts = @(Update-ShortcutsForRemovedCopies $installRoot @($outcome.cleanup.deleted)) } catch { $outcome.cleanup.shortcutError = $_.Exception.Message }
        $outcome.status=$(if ($outcome.cleanup.errors.Count) { 'partial' } else { 'complete' }); $outcome.reason='Updated app initialized and its main window loaded.'; break
      }
    }
    Start-Sleep -Milliseconds 500
  }
  $currentChallenge=Read-CleanupJson (Join-Path $state 'program-cleanup-pending.json')
  $ownsChallenge=$currentChallenge.token -eq $CleanupToken -and (-not $RollbackOnStartupFailure -or ($currentChallenge.attemptId -eq $AttemptId -and $currentChallenge.buildId -eq $BuildId))
  if ($RollbackOnStartupFailure -and $outcome.status -eq 'skipped' -and $ownsChallenge) {
    try {
      $challenge=Read-CleanupJson (Join-Path $state 'program-cleanup-pending.json')
      $recovery=Restore-PreviousProgram $installRoot $KeepPrevious $BuildId ([DateTime]::Parse($challenge.createdAt).ToUniversalTime())
      Write-ActivationResult $state $CleanupToken 'rolled-back' 'The update could not open the workspace. The previous program was restored; your library and sign-ins were not replaced.' $recovery
      $outcome.status='rolled-back'; $outcome.reason='The previous program was restored after startup failed.'
    } catch {
      Write-ActivationResult $state $CleanupToken 'recovery-failed' ('Startup failed and automatic recovery could not finish. Both program copies were preserved. '+$_.Exception.Message)
      $outcome.status='recovery-failed'; $outcome.reason=$_.Exception.Message
    }
  }
  $outcome.finishedAt=[DateTime]::UtcNow.ToString('o')
  if ($ownsChallenge) {
    Write-CleanupJson (Join-Path $state 'program-cleanup-result.json') $outcome
    Remove-Item -LiteralPath (Join-Path $state 'program-cleanup-pending.json') -Force
  }
}

if ($CleanupAfterLaunch) {
  try { Assert-InstallMode; Invoke-ProgramCleanupAfterLaunch; exit 0 }
  catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
}

try {
  Assert-InstallMode
  Write-InstallProgress 'starting' -Force
  Assert-ApplicationStopped
  $InstallHome = [IO.Path]::GetFullPath($InstallHome).TrimEnd('\')
  $Build = [IO.Path]::GetFullPath($Build).TrimEnd('\')
  if (-not (Test-Path -LiteralPath (Join-Path $Build 'Exomina.exe'))) { Fail "No packaged build at $Build. Run npm run package first." }
  if (Test-Path -LiteralPath (Join-Path $Build 'data')) { Fail 'The build folder unexpectedly contains app data.' }
  $ownerSid = [Security.Principal.SecurityIdentifier]::new($Owner)
  $null = New-Item -ItemType Directory -Force -Path $InstallHome
  $summary.installHome = $InstallHome
  $summary.damagedProgram = Set-DamagedProgramAside
  Initialize-CurrentUserProgram

  # Stage and verify first; never mirror into a working installation.
  $program = Install-Program $Build $InstallHome $BuildId $ExpectedManifest $ExpectedManifestHash $UpdateLauncherPid
  $app = Join-Path $InstallHome 'App'
  $summary.app = $program.app
  $summary.previousApp = $program.previous
  $summary.verifiedFiles = $program.verifiedFiles

  if ($MigrateFrom) {
    $MigrateFrom = [IO.Path]::GetFullPath($MigrateFrom).TrimEnd('\')
    foreach ($name in @('Private', 'Workspace')) {
      $from = Join-Path $MigrateFrom $name; $to = Join-Path $InstallHome $name
      if (-not (Test-Path -LiteralPath $from)) { continue }
      if ((Test-Path -LiteralPath $to) -and (Get-ChildItem -LiteralPath $to -Force | Select-Object -First 1)) { Fail "$to already contains data. Nothing was overwritten." }
      # Raw EFS copy with owner and ACLs: files stay encrypted for the same certificate.
      Copy-Tree $from $to @('/E', '/COPY:DATSO', '/DCOPY:DAT', '/EFSRAW')
      $acl = Get-Acl -LiteralPath $from
      Set-Acl -LiteralPath $to -AclObject $acl
      $before = (Get-ChildItem -LiteralPath $from -Recurse -Force -File | Measure-Object Length -Sum)
      $after = (Get-ChildItem -LiteralPath $to -Recurse -Force -File | Measure-Object Length -Sum)
      if ($before.Count -ne $after.Count -or $before.Sum -ne $after.Sum) { Fail "Copy verification failed for $name ($($before.Count) vs $($after.Count) files)." }
      $summary.migrated += [ordered]@{ name = $name; files = $after.Count; bytes = $after.Sum }
    }
  }

  if ($SourceFrom) {
    $SourceFrom = [IO.Path]::GetFullPath($SourceFrom).TrimEnd('\')
    $source = Join-Path $InstallHome 'Source'
    Copy-Tree $SourceFrom $source @('/E', '/XD', (Join-Path $SourceFrom 'release'), (Join-Path $SourceFrom 'output'), (Join-Path $SourceFrom 'data'), (Join-Path $SourceFrom 'dist'))
    # The owner can edit and rebuild the source without elevation (and git
    # accepts the repository as theirs).
    & (Join-Path $env:SystemRoot 'System32\icacls.exe') $source /setowner "*$Owner" /T /C /Q | Out-Null
    $acl = Get-Acl -LiteralPath $source
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($ownerSid, 'Modify', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
    Set-Acl -LiteralPath $source -AclObject $acl
    # Copied children carry explicit ACLs; make them inherit the grant above.
    & (Join-Path $env:SystemRoot 'System32\icacls.exe') (Join-Path $source '*') /reset /T /C /Q | Out-Null
    $summary.source = $source
  }

  # Start menu shortcut for the installing account.
  $programs = Join-Path ([Environment]::GetFolderPath('Programs')) 'Exomina.lnk'
  $summary.shortcut = Set-ProgramShortcut $programs $summary.app $InstallHome 'Exomina'
  $summary.ok = $true
  Write-InstallProgress 'done' -Force
  # Keep existing runner/UAC behavior: the installer exits, the app reopens without
  # elevation, and this bounded helper only prunes after the app confirms startup.
  try { $summary.programCleanup = Start-ProgramCleanup $InstallHome $program.previous $Build }
  catch {
    if ($UpdateLauncherPid -gt 0 -and $program.previous) { $null=Restore-PreviousProgram $InstallHome $program.previous $BuildId ([DateTime]::UtcNow); throw }
    $summary.programCleanup = @{status='deferred';reason=$_.Exception.Message}
  }
} catch {
  $summary.ok = $false; $summary.error = $_.Exception.Message
  # Failures after activation (including shortcut or helper launch failures)
  # must restore the working program too, not just directory-swap failures.
  if ($UpdateLauncherPid -gt 0 -and $program.previous -and (Test-Path -LiteralPath $program.previous) -and (Read-CleanupJson (Join-Path $InstallHome 'App\exomina.build.json')).id -eq $BuildId) {
    try { $summary.recovery=Restore-PreviousProgram $InstallHome $program.previous $BuildId ([DateTime]::UtcNow) }
    catch { $summary.recoveryError=$_.Exception.Message }
  }
  Write-InstallProgress 'failed' -Force
}
$json = $summary | ConvertTo-Json -Depth 4
if ($Report) { [IO.File]::WriteAllText($Report, $json, [Text.UTF8Encoding]::new($false)) }
$json
if (-not $summary.ok) { exit 1 }
