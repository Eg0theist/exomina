# Executes the production guard with synthetic process records only.
param(
 [Parameter(Mandatory=$true)][string]$Helper,
 [Parameter(Mandatory=$true)][string]$Target
)
$ErrorActionPreference='Stop'
# Global state is confined to this disposable PowerShell process; the helper
# executes in a separate script scope, so $script: state would be hidden.
$global:maintenanceQaProcesses=@()
$global:maintenanceQaProviderFailure=$false
$global:maintenanceQaQueries=0
# This shadow is intentionally never removed and has no real-provider fallback.
function Get-CimInstance {
 param([string]$ClassName)
 if($ClassName -ne 'Win32_Process'){throw 'Unexpected synthetic query.'}
 $global:maintenanceQaQueries++
 if($global:maintenanceQaProviderFailure){Write-Error 'Synthetic process provider unavailable.';return}
 $global:maintenanceQaProcesses
}
$harmless=[pscustomobject]@{ProcessId=0;Name='System';ExecutablePath=$null;CommandLine=$null}
$cases=@(
 @{name='harmless inventory';processes=@($harmless);expected='idle'},
 @{name='helper ignores itself';processes=@($harmless,[pscustomobject]@{ProcessId=$PID;Name='powershell.exe';ExecutablePath=($Target+'\helper.exe');CommandLine=$Target});expected='idle'},
 @{name='command line references target case insensitively';processes=@([pscustomobject]@{ProcessId=-1;Name='custom-runner.exe';ExecutablePath=$null;CommandLine=('runner "'+$Target.ToUpperInvariant()+'\job"')});expected='busy'},
 @{name='executable is beneath target case insensitively';processes=@([pscustomobject]@{ProcessId=-1;Name='custom-runner.exe';ExecutablePath=($Target.ToUpperInvariant()+'\bin\run.exe');CommandLine=$null});expected='busy'},
 @{name='known external runtime with missing command line';processes=@([pscustomobject]@{ProcessId=-1;Name='node.exe';ExecutablePath='C:\synthetic\node.exe';CommandLine=$null});expected='busy'},
 @{name='known external runtime with unrelated command line';processes=@([pscustomobject]@{ProcessId=-1;Name='node.exe';ExecutablePath='C:\synthetic\node.exe';CommandLine='node C:\synthetic\other-job.mjs'});expected='idle'},
 @{name='empty inventory is unknown';processes=@();expected='busy'},
 @{name='provider failure is not idle';processes=@();failure=$true;expected='error'}
)
foreach($runtime in @('Exomina.exe','electron.exe','python.exe','pythonw.exe','python3.12.exe','pwsh.exe','powershell.exe','cmd.exe','codex.exe','claude.exe')){
 $cases+=@{name=('unknown '+$runtime+' metadata');processes=@([pscustomobject]@{ProcessId=-1;Name=$runtime;ExecutablePath=$null;CommandLine=$null});expected='busy'}
}
$observations=@(foreach($case in $cases){
 $global:maintenanceQaProcesses=$case.processes
 $global:maintenanceQaProviderFailure=($case.failure -eq $true)
 $global:maintenanceQaQueries=0
 $output=@();$failureMessage=$null
 try{$output=@(& $Helper -Directory $Target)}catch{$failureMessage=$_.Exception.Message}
 [pscustomobject]@{name=$case.name;expected=$case.expected;output=$output;error=$failureMessage;queries=$global:maintenanceQaQueries}
})
ConvertTo-Json -InputObject $observations -Depth 5 -Compress
