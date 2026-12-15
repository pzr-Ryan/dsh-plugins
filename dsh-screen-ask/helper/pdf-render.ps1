param(
  [Parameter(Mandatory=$true)][string]$Path,
  [Parameter(Mandatory=$true)][string]$OutDir,
  [int]$MaxPages = 5
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

try {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    @{ ok = $false; code = 'PDF_NOT_FOUND'; message = 'PDF 文件不存在。' } | ConvertTo-Json -Compress
    exit 0
  }
  if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Storage.StorageFolder, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
  $null = [Windows.Data.Pdf.PdfPage, Windows.Data.Pdf, ContentType = WindowsRuntime]
  $null = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType = WindowsRuntime]

  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  if ($null -eq $asTaskGeneric) { throw '无法找到 WinRT AsTask 泛型方法。' }
  $asTaskAction = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'
  })[0]
  if ($null -eq $asTaskAction) { throw '无法找到 WinRT AsTask 动作方法。' }

  function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    return $netTask.Result
  }
  function AwaitAction($WinRtAction) {
    $netTask = $asTaskAction.Invoke($null, @($WinRtAction))
    $netTask.Wait(-1) | Out-Null
  }

  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Path)) ([Windows.Storage.StorageFile])
  try {
    $doc = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
  } catch {
    $msg = [string]$_.Exception.Message
    if ($msg -match 'password|encrypt|protected|密码|加密|8007052B') {
      @{ ok = $false; code = 'PDF_ENCRYPTED'; message = 'PDF 已加密或受密码保护。' } | ConvertTo-Json -Compress
      exit 0
    }
    throw
  }
  $pageCount = [int]$doc.PageCount
  if ($pageCount -le 0) {
    @{ ok = $false; code = 'PDF_NO_PAGES'; message = 'PDF 中没有页面。' } | ConvertTo-Json -Compress
    exit 0
  }
  if ($MaxPages -lt 1) { $MaxPages = 1 }
  $count = [Math]::Min($pageCount, $MaxPages)
  $folder = Await ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync($OutDir)) ([Windows.Storage.StorageFolder])
  $targetWidth = 1600
  $pages = @()
  for ($i = 0; $i -lt $count; $i++) {
    $pageNo = $i + 1
    $page = $doc.GetPage([uint32]$i)
    $fileName = ('page-' + $pageNo + '.png')
    $outFile = Await ($folder.CreateFileAsync($fileName, [Windows.Storage.CreationCollisionOption]::ReplaceExisting)) ([Windows.Storage.StorageFile])
    $stream = Await ($outFile.OpenAsync([Windows.Storage.FileAccessMode]::ReadWrite)) ([Windows.Storage.Streams.IRandomAccessStream])
    $opts = New-Object Windows.Data.Pdf.PdfPageRenderOptions
    $opts.DestinationWidth = [uint32]$targetWidth
    $size = $page.Size
    $height = 0
    if ($size.Width -gt 0) { $height = [int][Math]::Round([double]$targetWidth * [double]$size.Height / [double]$size.Width) }
    try {
      AwaitAction ($page.RenderToStreamAsync($stream, $opts))
      try { Await ($stream.FlushAsync()) ([bool]) | Out-Null } catch { }
    } finally {
      $stream.Dispose()
      $page.Dispose()
    }
    $pages += @{ page = $pageNo; file = $fileName; width = $targetWidth; height = $height }
  }
  try { $doc.Dispose() } catch { }
  @{ ok = $true; pages = $pages; pagesTotal = $pageCount; rendered = $count } | ConvertTo-Json -Compress -Depth 5
  exit 0
} catch {
  @{ ok = $false; code = 'PDF_RENDER_FAILED'; message = [string]$_.Exception.Message } | ConvertTo-Json -Compress
  exit 0
}
