<#
  Reports PowerShell dynamic-scope shadowing of script-level variables.

  A function that declares or assigns a local named like a script parameter
  (or a variable the script body assigns) makes every function it calls,
  directly or through others, read that local instead of the script value
  whenever the callee uses the bare name. 0.7.77's installer failed this way:
  its current-user seed set a local $UpdateLauncherPid = 0 and the nested
  "is Exomina closed?" check stopped exempting the update helper.

  Fix a finding by passing the value as a parameter, or by reading $script:Name
  in the callee. Output: one JSON object; exit code 1 when anything is found.
    powershell -NoProfile -File scripts\check-ps-scope.ps1 -Path scripts\install-windows.ps1
#>
param([Parameter(Mandatory)][string]$Path)
$ErrorActionPreference = 'Stop'
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile([IO.Path]::GetFullPath($Path), [ref]$tokens, [ref]$errors)
if ($errors.Count) { [ordered]@{ path = $Path; parseErrors = @($errors | ForEach-Object { $_.Message }) } | ConvertTo-Json -Compress; exit 2 }

$ignore = [Collections.Generic.HashSet[string]]::new([string[]]@('_','PSItem','args','input','this','null','true','false','matches','LASTEXITCODE','error','PSScriptRoot','PID','env'), [StringComparer]::OrdinalIgnoreCase)
function New-NameSet { ,[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase) }
function Get-AssignedNames($root, [switch]$TopLevelOnly) {
  $names = New-NameSet
  $nodes = $root.FindAll({ param($n) $n -is [Management.Automation.Language.AssignmentStatementAst] -or $n -is [Management.Automation.Language.ForEachStatementAst] }, -not $TopLevelOnly)
  foreach ($node in $nodes) {
    $target = if ($node -is [Management.Automation.Language.ForEachStatementAst]) { $node.Variable } else { $node.Left }
    while ($target -is [Management.Automation.Language.ConvertExpressionAst]) { $target = $target.Child }
    if ($target -is [Management.Automation.Language.VariableExpressionAst] -and $target.VariablePath.IsUnqualified) { [void]$names.Add($target.VariablePath.UserPath) }
  }
  ,$names
}

$functions = [ordered]@{}
foreach ($f in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] }, $true)) { $functions[$f.Name] = $f }

# Script-level names: the param block plus what the script body (outside functions) assigns.
$scriptNames = New-NameSet
if ($ast.ParamBlock) { foreach ($p in $ast.ParamBlock.Parameters) { [void]$scriptNames.Add($p.Name.VariablePath.UserPath) } }
foreach ($node in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.AssignmentStatementAst] }, $true)) {
  $inFunction = $false; $up = $node.Parent
  while ($up) { if ($up -is [Management.Automation.Language.FunctionDefinitionAst]) { $inFunction = $true; break }; $up = $up.Parent }
  $target = $node.Left; while ($target -is [Management.Automation.Language.ConvertExpressionAst]) { $target = $target.Child }
  if (-not $inFunction -and $target -is [Management.Automation.Language.VariableExpressionAst] -and $target.VariablePath.IsUnqualified) { [void]$scriptNames.Add($target.VariablePath.UserPath) }
}
$scriptNames.ExceptWith($ignore)

$facts = @{}
foreach ($name in $functions.Keys) {
  $f = $functions[$name]
  $declared = New-NameSet
  foreach ($p in @($f.Parameters) + @(if ($f.Body.ParamBlock) { $f.Body.ParamBlock.Parameters })) { if ($p) { [void]$declared.Add($p.Name.VariablePath.UserPath) } }
  $assigned = Get-AssignedNames $f.Body
  $reads = New-NameSet
  foreach ($v in $f.Body.FindAll({ param($n) $n -is [Management.Automation.Language.VariableExpressionAst] }, $true)) { if ($v.VariablePath.IsUnqualified) { [void]$reads.Add($v.VariablePath.UserPath) } }
  $calls = New-NameSet
  foreach ($c in $f.Body.FindAll({ param($n) $n -is [Management.Automation.Language.CommandAst] }, $true)) { $command = $c.GetCommandName(); if ($command -and $functions.Contains($command) -and $command -ne $name) { [void]$calls.Add($command) } }
  $facts[$name] = @{ declared = $declared; assigned = $assigned; reads = $reads; calls = $calls; line = $f.Extent.StartLineNumber }
}

$findings = [Collections.Generic.List[object]]::new()
foreach ($caller in $functions.Keys) {
  $own = $facts[$caller]
  $shadowed = New-NameSet; $shadowed.UnionWith($own.declared); $shadowed.UnionWith($own.assigned); $shadowed.IntersectWith($scriptNames)
  if (-not $shadowed.Count) { continue }
  $seen = New-NameSet; $queue = [Collections.Generic.Queue[string]]::new(); foreach ($c in $own.calls) { $queue.Enqueue($c) }
  while ($queue.Count) {
    $callee = $queue.Dequeue(); if (-not $seen.Add($callee)) { continue }
    foreach ($c in $facts[$callee].calls) { $queue.Enqueue($c) }
    foreach ($variable in $shadowed) {
      $f = $facts[$callee]
      if ($f.reads.Contains($variable) -and -not $f.declared.Contains($variable) -and -not $f.assigned.Contains($variable)) {
        $findings.Add([ordered]@{ variable = $variable; caller = $caller; callerLine = $own.line; how = $(if ($own.declared.Contains($variable)) { 'parameter' } else { 'assignment' }); callee = $callee; calleeLine = $f.line })
      }
    }
  }
}
[ordered]@{ path = $Path; functions = $functions.Count; scriptVariables = $scriptNames.Count; findings = @($findings) } | ConvertTo-Json -Depth 4 -Compress
if ($findings.Count) { exit 1 }
