param([Parameter(Mandatory)][string]$Output,[Parameter(Mandatory)][string]$Installer)
if ($env:EXOMINA_RND_STEP -eq '1') { throw 'Installer QA runs in owner adoption and packaging, not in R&D steps.' }
# Recovery update after protection software removed files from the main program.
# Production installer functions only; fake program files, isolated profile and
# local Programs roots. No real app is queried, launched, closed or changed.
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath($Output);$null=New-Item -ItemType Directory -Path $root -Force
$tokens=$null;$errors=$null
$syntax=[Management.Automation.Language.Parser]::ParseFile($Installer,[ref]$tokens,[ref]$errors)
if($errors.Count){throw ($errors|Out-String)}
foreach($definition in $syntax.FindAll({param($node)$node -is [Management.Automation.Language.FunctionDefinitionAst]},$false)){. ([scriptblock]::Create($definition.Extent.Text))}
$script:fakeProcesses=@()
function Get-Process {param($Name,$Id) return $script:fakeProcesses}
function Get-CimInstance {param($ClassName) return $null}
function New-ProgramRecoveryShortcut {param($installRoot,$previous) return 'synthetic-only'}
function Repair-RestoredShortcut {param($installRoot,$previous)}
function Assert($value,$message){if(-not $value){throw $message}}
function Must-Fail($body,$pattern){$failure=$null;try{& $body}catch{$failure=$_.Exception.Message};if(-not $failure -or $failure -notmatch $pattern){throw ('Expected refusal '+$pattern+'; got '+$failure)}}
function Build-Fixture($directory,$id){
  $null=New-Item -ItemType Directory -Path (Join-Path $directory 'resources\app.asar.unpacked\scripts') -Force
  [IO.File]::WriteAllText((Join-Path $directory 'Exomina.exe'),'FAKE PROGRAM '+$id+', NEVER EXECUTE')
  [IO.File]::WriteAllText((Join-Path $directory 'resources\app.asar'),$id)
  [IO.File]::WriteAllText((Join-Path $directory 'resources\app.asar.unpacked\scripts\install-windows.ps1'),'# synthetic helper, never execute')
  [IO.File]::WriteAllText((Join-Path $directory 'exomina.build.json'),(@{id=$id}|ConvertTo-Json -Compress))
}
function Get-Siblings($pattern){@(Get-ChildItem -LiteralPath $InstallHome -Directory -Force | Where-Object {$_.Name -match $pattern})}
$result=@{passed=$false;checks=@{};scope='Production installer functions; fake program files, isolated profile and local Programs roots; no live account data, shortcuts or application processes.'}
try{
  $env:LOCALAPPDATA=Join-Path $root 'Local'
  $ProfileHome=Join-Path $root 'ExistingProfile';$null=New-Item -ItemType Directory -Path $ProfileHome -Force
  foreach($name in @('Private','Source','Workspace')){$null=New-Item -ItemType Directory -Path (Join-Path $ProfileHome $name);[IO.File]::WriteAllText((Join-Path $ProfileHome ($name+'\sentinel.txt')),'unchanged')}
  $working=Join-Path $root 'working-package';$quarantined=Join-Path $root 'quarantined-package';$next=Join-Path $root 'new-package'
  Build-Fixture $working 'working-build-0107';Build-Fixture $quarantined 'removed-build-0108';Build-Fixture $next 'new-build-0110'
  $Report='';$AttemptId='';$ExpectedManifest='';$ExpectedManifestHash='';$MigrateFrom='';$SourceFrom=''
  $Owner=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $CurrentUser=$true;$InstallHome=Get-CurrentUserProgramHome $ProfileHome;$null=New-Item -ItemType Directory -Path $InstallHome -Force
  # The verified recovery copy Exomina runs from, and a main program whose
  # executable was quarantined after it had been installed.
  $UpdateLauncherPid=0;$BuildId='working-build-0107'
  $null=Install-Program $working $InstallHome $BuildId $ExpectedManifest $ExpectedManifestHash $UpdateLauncherPid
  $recovery=Join-Path $InstallHome ('App.previous-'+('a'*32));[IO.Directory]::Move((Join-Path $InstallHome 'App'),$recovery)
  $BuildId='removed-build-0108'
  $null=Install-Program $quarantined $InstallHome $BuildId $ExpectedManifest $ExpectedManifestHash $UpdateLauncherPid
  $app=Join-Path $InstallHome 'App';Remove-Item -LiteralPath (Join-Path $app 'Exomina.exe') -Force
  Assert (-not (Test-ProgramInventory $app)) 'The damaged fixture still verified'
  Assert (Test-ProgramInventory $recovery) 'Recovery fixture invalid'
  # The update runs from Recovery while its helper (a fake process) stays alive.
  $UpdateLauncherPid=4242;$script:fakeProcesses=@([pscustomobject]@{Id=4242});$PreviousApp=$recovery;$BuildId='new-build-0110'
  # Before the fix, the installer stopped here and no update could ever install.
  Must-Fail {Install-Program $next $InstallHome $BuildId $ExpectedManifest $ExpectedManifestHash $UpdateLauncherPid} 'could not be verified for automatic recovery'
  Assert ((Get-Siblings '^App\.next-').Count -eq 0) 'A refused update left a staged copy'
  $result.checks.oldPathStillRefusesWithoutRepair=$true
  # Recovery copy damaged as well: nothing moves.
  $probe=Join-Path $recovery 'resources\app.asar';$saved=[IO.File]::ReadAllText($probe);[IO.File]::WriteAllText($probe,'tampered')
  Must-Fail {Set-DamagedProgramAside} 'Neither the installed program nor its recovery copy'
  Assert (Test-Path -LiteralPath $app) 'App moved although recovery failed verification'
  [IO.File]::WriteAllText($probe,$saved)
  $result.checks.unverifiedRecoveryKeepsBothCopies=$true
  # Only an in-app update started from a recovery sibling may move App.
  $PreviousApp=$app;Assert ($null -eq (Set-DamagedProgramAside)) 'Moved the program the update started from';$PreviousApp=$recovery
  $UpdateLauncherPid=0;Assert ($null -eq (Set-DamagedProgramAside)) 'Moved App outside an in-app update';$UpdateLauncherPid=4242
  $CurrentUser=$false;Assert ($null -eq (Set-DamagedProgramAside)) 'Moved a protected installation';$CurrentUser=$true
  Assert (Test-Path -LiteralPath (Join-Path $app 'resources\app.asar')) 'Damaged App changed by refused paths'
  $result.checks.onlyRecoveryUpdatesMoveProgram=$true
  # Another running Exomina still blocks the move.
  $script:fakeProcesses=@([pscustomobject]@{Id=4242},[pscustomobject]@{Id=7})
  Must-Fail {Set-DamagedProgramAside} 'Quit Exomina'
  Assert (Test-Path -LiteralPath $app) 'App moved while another app ran'
  $script:fakeProcesses=@([pscustomobject]@{Id=4242})
  $result.checks.runningAppBlocksRepair=$true
  # The fixed sequence: move the damaged copy aside, rebuild the rollback from
  # Recovery, then activate the new build with that rollback.
  Assert-InstallMode
  $aside=Set-DamagedProgramAside
  Assert ($aside -and [IO.Path]::GetFileName($aside) -match '^App\.damaged-[a-f0-9]{32}$') 'Damaged copy not moved aside'
  Assert (-not (Test-Path -LiteralPath $app)) 'App still present after repair'
  Assert ((Read-CleanupJson (Join-Path $aside 'exomina.build.json')).id -eq 'removed-build-0108') 'Wrong copy moved aside'
  Assert (Test-Path -LiteralPath (Join-Path $aside 'resources\app.asar')) 'Damaged copy lost files'
  $result.checks.damagedCopyPreservedForReview=$true
  Initialize-CurrentUserProgram
  Assert (Test-ProgramInventory $app) 'Rollback was not rebuilt from Recovery'
  Assert ((Read-CleanupJson (Join-Path $app 'exomina.build.json')).id -eq 'working-build-0107') 'Rollback rebuilt from the wrong build'
  $activated=Install-Program $next $InstallHome $BuildId $ExpectedManifest $ExpectedManifestHash $UpdateLauncherPid
  Assert ((Read-CleanupJson (Join-Path $app 'exomina.build.json')).id -eq 'new-build-0110') 'New build not active'
  Assert (Test-ProgramInventory $app) 'Updated inventory invalid'
  Assert (Test-ProgramInventory $activated.previous) 'Rollback copy invalid'
  Assert ((Read-CleanupJson (Join-Path $activated.previous 'exomina.build.json')).id -eq 'working-build-0107') 'Rollback is not the recovery build'
  Assert (Test-ProgramInventory $recovery) 'Recovery copy changed during the update'
  Assert-ProfileBinding $app $ProfileHome
  $result.checks.recoveryUpdateInstallsWithVerifiedRollback=$true
  # After cleanup removes an old copy, a taskbar pin or Start entry that opened
  # it opens the active program. The recovery entry and other links stay as they are.
  $links=Join-Path $root 'shortcuts';$null=New-Item -ItemType Directory -Path $links -Force
  $gone=Join-Path $InstallHome ('App.previous-'+('b'*32));$shell=New-Object -ComObject WScript.Shell
  foreach($name in @('Exomina.lnk','Exomina Recovery.lnk')){$link=$shell.CreateShortcut((Join-Path $links $name));$link.TargetPath=Join-Path $gone 'Exomina.exe';$link.Save()}
  $notepad=Join-Path $env:SystemRoot 'notepad.exe';$link=$shell.CreateShortcut((Join-Path $links 'Other.lnk'));$link.TargetPath=$notepad;$link.Save()
  $updated=@(Update-ShortcutsForRemovedCopies $InstallHome @($gone) @($links))
  Assert ($updated.Count -eq 1) ('Expected one shortcut update, got '+$updated.Count)
  Assert ($shell.CreateShortcut((Join-Path $links 'Exomina.lnk')).TargetPath -ieq (Join-Path $InstallHome 'App\Exomina.exe')) 'Pin to the removed copy was not retargeted'
  Assert ($shell.CreateShortcut((Join-Path $links 'Exomina Recovery.lnk')).TargetPath -ieq (Join-Path $gone 'Exomina.exe')) 'The recovery entry was changed'
  Assert ($shell.CreateShortcut((Join-Path $links 'Other.lnk')).TargetPath -ieq $notepad) 'An unrelated shortcut was changed'
  Assert (@(Update-ShortcutsForRemovedCopies $InstallHome @() @($links)).Count -eq 0) 'Shortcuts changed without a removed copy'
  $result.checks.shortcutsToRemovedCopyOpenActiveProgram=$true
  $recovered=Restore-PreviousProgram $InstallHome $activated.previous 'new-build-0110' ([DateTime]::UtcNow)
  Assert ($recovered.status -eq 'rolled-back' -and (Read-CleanupJson (Join-Path $app 'exomina.build.json')).id -eq 'working-build-0107') 'Startup rollback failed after repair'
  $result.checks.startupRollbackStillWorks=$true
  # A main program that also lost its location file is damaged, not foreign.
  Remove-Item -LiteralPath (Join-Path $app 'Exomina.exe') -Force;Remove-Item -LiteralPath (Join-Path $app 'exomina.paths.json') -Force
  Assert-InstallMode
  $second=Set-DamagedProgramAside
  Assert ($second -and -not (Test-Path -LiteralPath $app)) 'Program without location file not moved aside'
  $result.checks.missingLocationFileTreatedAsDamage=$true
  Assert ((Get-Siblings '^App\.damaged-').Count -eq 2) 'A damaged copy was deleted'
  foreach($name in @('Private','Source','Workspace')){Assert ([IO.File]::ReadAllText((Join-Path $ProfileHome ($name+'\sentinel.txt'))) -ceq 'unchanged') 'Profile folder changed'}
  $result.checks.profileFoldersUntouched=$true
  # Windows PowerShell ignores a module path inherited from PowerShell 7. A
  # stand-in for pwsh's Microsoft.PowerShell.Security that 5.1 cannot load is
  # placed first, as Exomina's environment does when it was started from pwsh.
  $fakeModules=Join-Path $root 'pwsh-modules';$fakeSecurity=Join-Path $fakeModules 'Microsoft.PowerShell.Security'
  $null=New-Item -ItemType Directory -Path $fakeSecurity -Force
  # Like pwsh's manifest, it claims Get-Acl but needs an assembly Windows
  # PowerShell cannot resolve, so loading it fails the same way.
  [IO.File]::WriteAllText((Join-Path $fakeSecurity 'Microsoft.PowerShell.Security.psd1'),"@{ GUID='A94C8C7E-9810-47C0-B8AF-65089C13A35A'; ModuleVersion='7.0.0.0'; CompatiblePSEditions=@('Core'); PowerShellVersion='3.0'; FunctionsToExport=@(); CmdletsToExport='Get-Acl','Set-Acl'; AliasesToExport=@(); NestedModules='Microsoft.PowerShell.Security.dll'; RequiredAssemblies='Exomina.Qa.PowerShell7Only.Security.dll' }")
  $normalize=($syntax.FindAll({param($node)$node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Use-WindowsPowerShellModules'},$false)|Select-Object -First 1).Extent.Text
  Assert $normalize 'Installer has no module path guard'
  $probeScript=Join-Path $root 'module-probe.ps1'
  [IO.File]::WriteAllText($probeScript,"param([switch]`$Guard)`n`$ErrorActionPreference='Stop'`n$normalize`nif(`$Guard){Use-WindowsPowerShellModules}`ntry{`$null=Get-Acl -LiteralPath `$env:SystemRoot;'acl-ok'}catch{'acl-failed'}")
  $inherited=$fakeModules+';'+[Environment]::GetEnvironmentVariable('PSModulePath','Process')
  $cache=Join-Path $root 'module-analysis-cache'
  $runProbe={param([bool]$guard)
    $info=[Diagnostics.ProcessStartInfo]::new((Join-Path $PSHOME 'powershell.exe'));$info.UseShellExecute=$false;$info.RedirectStandardOutput=$true;$info.CreateNoWindow=$true
    $info.Arguments='-NoProfile -NonInteractive -File "'+$probeScript+'"'+$(if($guard){' -Guard'}else{''})
    $info.EnvironmentVariables['PSModulePath']=$inherited;$info.EnvironmentVariables['PSModuleAnalysisCachePath']=$cache
    $process=[Diagnostics.Process]::Start($info);$text=$process.StandardOutput.ReadToEnd();$process.WaitForExit();return $text.Trim()}
  $without=& $runProbe $false;$with=& $runProbe $true
  $result.moduleProbe=@{withoutGuard=$without;withGuard=$with}
  Assert ($without -eq 'acl-failed') ('The stand-in module did not reproduce the inherited-path failure: '+$without)
  Assert ($with -eq 'acl-ok') ('The installer guard did not restore Get-Acl: '+$with)
  $result.checks.inheritedPowerShell7ModulePathIgnored=$true
  $result.passed=$true
}catch{$result.error=$_.Exception.ToString();throw}finally{
  [IO.File]::WriteAllText((Join-Path $root 'damaged-program-update.json'),($result|ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
  $result|ConvertTo-Json -Depth 5
}
