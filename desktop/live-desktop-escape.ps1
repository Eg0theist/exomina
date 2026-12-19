param(
  [int]$PollMs = 25
)

$ErrorActionPreference = 'Stop'
if ($PollMs -lt 10) { $PollMs = 10 }
if ($PollMs -gt 200) { $PollMs = 200 }

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class ExominaLiveKeyWatch {
  [DllImport("user32.dll")]
  public static extern short GetAsyncKeyState(int vKey);
}
"@

# Non-swallowing Escape key-down observer (VK_ESCAPE = 0x1B).
# Only emits rising edges so single Escape still reaches the foreground app undisturbed.
$wasDown = $false
[Console]::Out.WriteLine('{"event":"ready"}')
[Console]::Out.Flush()

while ($true) {
  $state = [ExominaLiveKeyWatch]::GetAsyncKeyState(0x1B)
  $isDown = (($state -band 0x8000) -ne 0)
  if ($isDown -and -not $wasDown) {
    $ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    [Console]::Out.WriteLine("{`"event`":`"escape`",`"at`":$ts}")
    [Console]::Out.Flush()
  }
  $wasDown = $isDown
  Start-Sleep -Milliseconds $PollMs
}
