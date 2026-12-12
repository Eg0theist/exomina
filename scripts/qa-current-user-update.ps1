param([Parameter(Mandatory)][string]$Output,[Parameter(Mandatory)][string]$Installer)
if ($env:EXOMINA_RND_STEP -eq '1') { throw 'Installer QA runs in owner adoption and packaging, not in R&D steps.' }
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath($Output);$null=New-Item -ItemType Directory -Path $root -Force
$tokens=$null;$errors=$null
$syntax=[Management.Automation.Language.Parser]::ParseFile($Installer,[ref]$tokens,[ref]$errors)
if($errors.Count){throw ($errors|Out-String)}
foreach($definition in $syntax.FindAll({param($node)$node -is [Management.Automation.Language.FunctionDefinitionAst]},$false)){. ([scriptblock]::Create($definition.Extent.Text))}
# No real app is queried, launched, closed or changed in this fixture.
function Get-Process {param($Name,$Id) return $null}
function Get-CimInstance {param($ClassName) return $null}
function New-ProgramRecoveryShortcut {param($installRoot,$previous) return 'synthetic-only'}
function Repair-RestoredShortcut {param($installRoot,$previous)}
function Assert($value,$message){if(-not $value){throw $message}}
function Must-Fail($body,$pattern){$failure=$null;try{& $body}catch{$failure=$_.Exception.Message};if(-not $failure -or $failure -notmatch $pattern){throw ('Expected refusal '+$pattern+'; got '+$failure)}}
function Build-Fixture($directory,$id){
  $null=New-Item -ItemType Directory -Path (Join-Path $directory 'resources\app.asar.unpacked\scripts') -Force
  [IO.File]::WriteAllText((Join-Path $directory 'Exomina.exe'),'FAKE PROGRAM, NEVER EXECUTE')
  [IO.File]::WriteAllText((Join-Path $directory 'resources\app.asar'),$id)
  [IO.File]::WriteAllText((Join-Path $directory 'resources\app.asar.unpacked\scripts\install-windows.ps1'),'# synthetic helper, never execute')
  [IO.File]::WriteAllText((Join-Path $directory 'exomina.build.json'),(@{id=$id}|ConvertTo-Json -Compress))
}
$result=@{passed=$false;checks=@{};scope='Production installer functions; fake program files, isolated profile and local Programs roots; no live account data, shortcuts or application processes.'}
try{
  $env:LOCALAPPDATA=Join-Path $root 'Local'
  $ProfileHome=Join-Path $root 'ExistingProfile';$null=New-Item -ItemType Directory -Path $ProfileHome -Force
  foreach($name in @('Private','Source','Workspace')){$null=New-Item -ItemType Directory -Path (Join-Path $ProfileHome $name);[IO.File]::WriteAllText((Join-Path $ProfileHome ($name+'\sentinel.txt')),'unchanged')}
  $old=Join-Path $root 'old-package';$next=Join-Path $root 'new-package';Build-Fixture $old 'old-build-0001';Build-Fixture $next 'new-build-0002'
  $Report='';$BuildId='old-build-0001';$AttemptId='';$UpdateLauncherPid=0;$ExpectedManifest='';$ExpectedManifestHash='';$CurrentUser=$false
  $program=Install-Program $old $ProfileHome $BuildId $ExpectedManifest $ExpectedManifestHash $UpdateLauncherPid
  Assert (Test-ProgramInventory (Join-Path $ProfileHome 'App')) 'Initial inventory invalid'
  $previousMarker=[IO.File]::ReadAllText((Join-Path $ProfileHome 'App\exomina.paths.json'))
  $CurrentUser=$true;$PreviousApp=Join-Path $ProfileHome 'App';$InstallHome=Get-CurrentUserProgramHome $ProfileHome
  $Owner=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$MigrateFrom='';$SourceFrom=''
  Assert-InstallMode
  $null=New-Item -ItemType Directory -Path $InstallHome -Force
  Initialize-CurrentUserProgram
  Assert-ProfileBinding (Join-Path $InstallHome 'App') $ProfileHome
  Assert (Test-ProgramInventory (Join-Path $InstallHome 'App')) 'Seed rollback inventory invalid'
  Assert ([IO.File]::ReadAllText((Join-Path $ProfileHome 'App\exomina.paths.json')) -ceq $previousMarker) 'Original profile marker changed'
  $result.checks.seedPreservesOriginal=$true
  $BuildId='new-build-0002';$UpdateLauncherPid=42
  $activated=Install-Program $next $InstallHome $BuildId $ExpectedManifest $ExpectedManifestHash $UpdateLauncherPid
  Assert-ProfileBinding (Join-Path $InstallHome 'App') $ProfileHome
  Assert (Test-ProgramInventory (Join-Path $InstallHome 'App')) 'Updated inventory invalid'
  Assert (Test-ProgramInventory $activated.previous) 'Previous program not verified'
  Assert ([IO.File]::ReadAllText((Join-Path $activated.previous 'exomina.paths.json')) -ceq [IO.File]::ReadAllText((Join-Path $InstallHome 'App\exomina.paths.json'))) 'Rollback profile binding differs'
  $result.checks.updateKeepsProfileAndRollback=$true
  foreach($name in @('Private','Source','Workspace')){Assert ([IO.File]::ReadAllText((Join-Path $ProfileHome ($name+'\sentinel.txt'))) -ceq 'unchanged') 'Profile folder changed'}
  $result.checks.profileFoldersUntouched=$true
  $recovered=Restore-PreviousProgram $InstallHome $activated.previous 'new-build-0002' ([DateTime]::UtcNow)
  Assert ($recovered.status -eq 'rolled-back') 'User program did not roll back'
  Assert ((Read-CleanupJson (Join-Path $InstallHome 'App\exomina.build.json')).id -eq 'old-build-0001') 'Wrong recovered build'
  Assert-ProfileBinding (Join-Path $InstallHome 'App') $ProfileHome
  $result.checks.failedUserUpdateRollsBack=$true
  $validHome=$InstallHome;$InstallHome=Join-Path $root 'unapproved';Must-Fail {Assert-InstallMode} 'dedicated';$InstallHome=$validHome
  $MigrateFrom=$ProfileHome;Must-Fail {Assert-InstallMode} 'cannot migrate';$MigrateFrom=''
  $SourceFrom=$root;Must-Fail {Assert-InstallMode} 'cannot migrate';$SourceFrom=''
  Must-Fail {Assert-ProfileBinding (Join-Path $InstallHome 'App') (Join-Path $root 'OtherProfile')} 'another profile'
  $result.checks.unsafePathsAndMigrationRefused=$true
  # Exercise recovery-copy seeding at the current-user location too.
  $retained=Join-Path $InstallHome ('App.previous-'+('f'*32));[IO.Directory]::Move((Join-Path $InstallHome 'App'),$retained)
  # The real update helper runs as Exomina.exe during this seed. Its exemption
  # must survive the seed's own local reset of the launcher PID.
  $UpdateLauncherPid=4242;$script:fakeProcesses=@([pscustomobject]@{Id=4242})
  function Get-Process {param($Name,$Id) return $script:fakeProcesses}
  $PreviousApp=$retained;Initialize-CurrentUserProgram
  Assert (Test-ProgramInventory (Join-Path $InstallHome 'App')) 'Recovery seed invalid'
  $result.checks.recoveryLocationSupported=$true
  $result.checks.seedExemptsUpdateHelper=$true
  $script:fakeProcesses=@([pscustomobject]@{Id=4242},[pscustomobject]@{Id=7})
  Must-Fail {Assert-ApplicationStopped} 'Quit Exomina'
  $result.checks.otherRunningAppStillRefused=$true
  function Get-Process {param($Name,$Id) return $null}
  $result.programHome=$InstallHome;$result.profileHome=$ProfileHome;$result.passed=$true
}catch{$result.error=$_.Exception.ToString();throw}finally{
  [IO.File]::WriteAllText((Join-Path $root 'current-user-update.json'),($result|ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
  $result|ConvertTo-Json -Depth 5
}
