param(
  [Parameter(Mandatory=$true)][string]$Path,
  [string]$Language = 'zh-Hans-CN'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

try {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    @{ ok = $false; code = 'IMAGE_NOT_FOUND'; message = 'OCR 临时图片不存在。' } | ConvertTo-Json -Compress
    exit 0
  }
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  if ($null -eq $asTaskGeneric) { throw '无法找到 WinRT AsTask 泛型方法。' }

  function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    return $netTask.Result
  }

  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Path)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])

  $lang = New-Object -TypeName Windows.Globalization.Language -ArgumentList $Language
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
  if ($null -eq $engine) {
    $available = @()
    foreach ($l in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) { $available += $l.LanguageTag }
    @{ ok = $false; code = 'LANGUAGE_UNAVAILABLE'; message = ('系统未安装 OCR 语言包：' + $Language); available = $available } | ConvertTo-Json -Compress
    exit 0
  }
  $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $lines = @()
  foreach ($line in $result.Lines) {
    if ($null -ne $line -and $line.Text) { $lines += [string]$line.Text }
  }
  @{ ok = $true; text = ($lines -join "`n"); lines = $lines; language = $Language; width = $decoder.PixelWidth; height = $decoder.PixelHeight } | ConvertTo-Json -Compress -Depth 4
  $stream.Dispose()
  exit 0
} catch {
  @{ ok = $false; code = 'OCR_FAILED'; message = [string]$_.Exception.Message } | ConvertTo-Json -Compress
  exit 0
}
