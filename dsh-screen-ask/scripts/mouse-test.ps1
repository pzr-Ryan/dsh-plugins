param([string]$Action='click',[int]$X1=0,[int]$Y1=0,[int]$X2=0,[int]$Y2=0,[int]$GapMs=250)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class MouseNative {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
}
"@
[MouseNative]::SetProcessDPIAware() | Out-Null
function MoveTo([int]$x,[int]$y){ [MouseNative]::SetCursorPos($x,$y) | Out-Null; Start-Sleep -Milliseconds 20 }
function Down { [MouseNative]::mouse_event(0x0002,0,0,0,[UIntPtr]::Zero) }
function Up { [MouseNative]::mouse_event(0x0004,0,0,0,[UIntPtr]::Zero) }
if ($Action -eq 'click') {
  MoveTo $X1 $Y1
  Start-Sleep -Milliseconds 120
  Down; Start-Sleep -Milliseconds 60; Up
  Write-Output "clicked $X1,$Y1"
} elseif ($Action -eq 'drag') {
  MoveTo $X1 $Y1
  Start-Sleep -Milliseconds 150
  Down
  Start-Sleep -Milliseconds 80
  $steps = 18
  for ($i=1; $i -le $steps; $i++) {
    $x = [int]($X1 + ($X2 - $X1) * $i / $steps)
    $y = [int]($Y1 + ($Y2 - $Y1) * $i / $steps)
    MoveTo $x $y
    Start-Sleep -Milliseconds 18
  }
  Start-Sleep -Milliseconds $GapMs
  Up
  Write-Output "dragged $X1,$Y1 -> $X2,$Y2"
}
