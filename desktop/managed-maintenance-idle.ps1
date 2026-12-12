param([Parameter(Mandatory=$true)][string]$Directory)
$ErrorActionPreference='Stop'
$target=[IO.Path]::GetFullPath($Directory).TrimEnd('\')
$busy=$false;$observed=$false
foreach($entry in Get-CimInstance Win32_Process){
 $observed=$true
 if($entry.ProcessId -eq $PID){continue}
 if(($entry.ExecutablePath -and $entry.ExecutablePath.StartsWith($target+'\',[StringComparison]::OrdinalIgnoreCase)) -or ($entry.CommandLine -and $entry.CommandLine.IndexOf($target,[StringComparison]::OrdinalIgnoreCase) -ge 0)){$busy=$true;break}
 if($entry.Name -match '^(Exomina|electron|node|python(?:w|[0-9.]*)?|pwsh|powershell|cmd|codex|claude)(?:\.exe)?$' -and -not $entry.CommandLine){$busy=$true;break}
}
# An empty provider result does not establish that the fixture is idle.
if($busy -or -not $observed){'busy'}else{'idle'}
