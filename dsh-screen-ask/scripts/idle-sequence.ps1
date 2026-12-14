param([int]$Frames=40,[int]$IntervalMs=200,[int]$X=1032,[int]$Y=848,[int]$W=416,[int]$H=440)
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class DpiAwareSeq { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'
[DpiAwareSeq]::SetProcessDPIAware() | Out-Null
Add-Type -AssemblyName System.Drawing
$dir = Join-Path $PSScriptRoot '..\design\shots\idle-seq'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
Get-ChildItem $dir -Filter 'f*.png' -ErrorAction SilentlyContinue | Remove-Item -Force
for ($i=0; $i -lt $Frames; $i++) {
  $bmp=New-Object System.Drawing.Bitmap $W,$H
  $g=[System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($X,$Y,0,0,(New-Object System.Drawing.Size $W,$H))
  $bmp.Save((Join-Path $dir ('f{0:d3}.png' -f $i)))
  $g.Dispose(); $bmp.Dispose()
  Start-Sleep -Milliseconds $IntervalMs
}
Write-Output 'done'