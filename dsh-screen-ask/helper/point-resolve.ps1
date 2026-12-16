param(
  [Parameter(Mandatory = $true)][int]$X,
  [Parameter(Mandatory = $true)][int]$Y
)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}

function Write-Result($obj) {
  $json = $obj | ConvertTo-Json -Compress -Depth 6
  [Console]::Out.WriteLine($json)
  exit 0
}
function Fail([string]$reason, [string]$message, [string]$name) {
  $o = @{ ok = $false; reason = $reason }
  if ($message) { $o.message = $message }
  if ($name) { $o.name = $name }
  Write-Result $o
}

try {
  Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Collections.Generic;

public static class PickNative {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L; public int T; public int R; public int B; }

  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT pt);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
  [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hWnd, ref POINT p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr VirtualAllocEx(IntPtr hProc, IntPtr addr, UIntPtr size, uint alloc, uint protect);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool VirtualFreeEx(IntPtr hProc, IntPtr addr, UIntPtr size, uint freeType);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool WriteProcessMemory(IntPtr hProc, IntPtr addr, byte[] buf, UIntPtr size, out UIntPtr written);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool ReadProcessMemory(IntPtr hProc, IntPtr addr, byte[] buf, UIntPtr size, out UIntPtr read);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);

  public static void InitDpi() {
    try {
      if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
    } catch { }
    try { SetProcessDPIAware(); } catch { }
  }

  public static string ClassName(IntPtr h) {
    var sb = new StringBuilder(256);
    try { GetClassName(h, sb, sb.Capacity); } catch { }
    return sb.ToString();
  }
  public static string WindowText(IntPtr h) {
    var sb = new StringBuilder(512);
    try { GetWindowText(h, sb, sb.Capacity); } catch { }
    return sb.ToString();
  }
  public static IntPtr RootWindowAt(int x, int y) {
    POINT pt = new POINT(); pt.X = x; pt.Y = y;
    IntPtr h = WindowFromPoint(pt);
    if (h == IntPtr.Zero) return IntPtr.Zero;
    try {
      IntPtr root = GetAncestor(h, 2); // GA_ROOT
      return root != IntPtr.Zero ? root : h;
    } catch { return h; }
  }
  public static bool PointInWindow(IntPtr h, int x, int y) {
    RECT r;
    if (!GetWindowRect(h, out r)) return false;
    return x >= r.L && x < r.R && y >= r.T && y < r.B;
  }
  public static IntPtr[] FindDesktopListViews() {
    var list = new List<IntPtr>();
    var seen = new HashSet<IntPtr>();
    Action<IntPtr> addFromTop = (top) => {
      if (top == IntPtr.Zero) return;
      IntPtr def = FindWindowEx(top, IntPtr.Zero, "SHELLDLL_DefView", null);
      if (def == IntPtr.Zero) return;
      IntPtr lv = FindWindowEx(def, IntPtr.Zero, "SysListView32", null);
      if (lv != IntPtr.Zero && seen.Add(lv)) list.Add(lv);
    };
    try {
      EnumWindows((h, l) => {
        string cls = ClassName(h);
        if (cls == "Progman" || cls == "WorkerW") addFromTop(h);
        return true;
      }, IntPtr.Zero);
    } catch { }
    return list.ToArray();
  }

  static bool WriteBytes(IntPtr hp, IntPtr addr, byte[] data, int len) {
    UIntPtr w;
    return WriteProcessMemory(hp, addr, data, new UIntPtr((uint)len), out w);
  }
  static bool ReadBytes(IntPtr hp, IntPtr addr, byte[] data, int len) {
    UIntPtr r;
    return ReadProcessMemory(hp, addr, data, new UIntPtr((uint)len), out r);
  }
  public static bool GetItemAtPoint(IntPtr lv, int screenX, int screenY, out int itemIndex, out string itemText, out uint hitFlags) {
    itemIndex = -1; itemText = ""; hitFlags = 0;
    if (IntPtr.Size != 8) return false;
    POINT c; c.X = screenX; c.Y = screenY;
    if (!ScreenToClient(lv, ref c)) return false;
    uint pid;
    GetWindowThreadProcessId(lv, out pid);
    if (pid == 0) return false;
    IntPtr hp = OpenProcess(0x00000438, false, pid);
    if (hp == IntPtr.Zero) return false;
    IntPtr remote = VirtualAllocEx(hp, IntPtr.Zero, new UIntPtr(4096), 0x3000, 0x04);
    if (remote == IntPtr.Zero) { CloseHandle(hp); return false; }
    try {
      // LVM_HITTEST (0x1012) with LVHITTESTINFO in target process memory (x64 layout 24 bytes)
      byte[] buf = new byte[24];
      Buffer.BlockCopy(BitConverter.GetBytes(c.X), 0, buf, 0, 4);
      Buffer.BlockCopy(BitConverter.GetBytes(c.Y), 0, buf, 4, 4);
      if (!WriteBytes(hp, remote, buf, 24)) return false;
      SendMessage(lv, 0x1012, IntPtr.Zero, remote);
      if (!ReadBytes(hp, remote, buf, 24)) return false;
      hitFlags = BitConverter.ToUInt32(buf, 8);
      itemIndex = BitConverter.ToInt32(buf, 12);
      if (itemIndex < 0) return true;
      if ((hitFlags & 14u) == 0) { itemIndex = -1; return true; }
      // LVM_GETITEMTEXTW (0x1073) with LVITEMW (x64 88 bytes)
      byte[] item = new byte[88];
      Buffer.BlockCopy(BitConverter.GetBytes((uint)1), 0, item, 0, 4);          // mask = LVIF_TEXT
      Buffer.BlockCopy(BitConverter.GetBytes(itemIndex), 0, item, 4, 4);        // iItem
      Buffer.BlockCopy(BitConverter.GetBytes(0), 0, item, 8, 4);                // iSubItem
      IntPtr remoteText = IntPtr.Add(remote, 256);
      Buffer.BlockCopy(BitConverter.GetBytes(remoteText.ToInt64()), 0, item, 24, 8); // pszText
      Buffer.BlockCopy(BitConverter.GetBytes(260), 0, item, 32, 4);             // cchTextMax
      if (!WriteBytes(hp, remote, item, 88)) return false;
      SendMessage(lv, 0x1073, new IntPtr(itemIndex), remote);
      byte[] tbuf = new byte[520];
      if (!ReadBytes(hp, remoteText, tbuf, 520)) return false;
      string s = Encoding.Unicode.GetString(tbuf);
      int z = s.IndexOf('\0');
      if (z >= 0) s = s.Substring(0, z);
      itemText = s;
      return true;
    } finally {
      VirtualFreeEx(hp, remote, UIntPtr.Zero, 0x8000);
      CloseHandle(hp);
    }
  }
}
'@
  [PickNative]::InitDpi() | Out-Null
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  Add-Type -AssemblyName WindowsBase

  $rootHwnd = [PickNative]::RootWindowAt($X, $Y)
  if ($rootHwnd -eq [IntPtr]::Zero) { Fail 'blank' '没有找到可读取的文件，请重新点击，或改用系统文件框。' }
  $rootClass = [PickNative]::ClassName($rootHwnd)

  function Test-ShortcutExt([string]$ext) {
    return @('.lnk', '.url', '.exe', '.msi', '.com', '.scr', '.pif') -contains $ext.ToLowerInvariant()
  }
  function Test-VirtualIconName([string]$n) {
    return @('此电脑', 'This PC', '网络', 'Network', '回收站', 'Recycle Bin', '控制面板', 'Control Panel') -contains $n
  }
  function Test-SameName([string]$itemName, [string]$itemPath, [string]$target) {
    if ($itemName -ieq $target) { return $true }
    try {
      $fileName = [System.IO.Path]::GetFileName($itemPath)
      $baseName = [System.IO.Path]::GetFileNameWithoutExtension($itemPath)
      if ($fileName -ieq $target -or $baseName -ieq $target) { return $true }
    } catch { }
    return $false
  }
  function Resolve-ShellItems($items, [string]$target) {
    $matches = @()
    if ($null -eq $items) { return $matches }
    $count = 0
    try { $count = [int]$items.Count } catch { $count = 0 }
    for ($i = 0; $i -lt $count; $i++) {
      $it = $null
      try { $it = $items.Item($i) } catch { continue }
      if ($null -eq $it) { continue }
      $name = ''
      $path = ''
      try { $name = [string]$it.Name } catch { }
      try { $path = [string]$it.Path } catch { }
      if (Test-SameName $name $path $target) {
        $matches += [pscustomobject]@{ Item = $it; Name = $name; Path = $path }
      }
    }
    return $matches
  }

  if ($rootClass -eq 'CabinetWClass') {
    $point = New-Object System.Windows.Point([double]$X, [double]$Y)
    $el = $null
    try { $el = [System.Windows.Automation.AutomationElement]::FromPoint($point) } catch { Fail 'resolver-failed' '无法识别资源管理器中的文件，请改用系统文件框。' }
    if ($null -eq $el) { Fail 'blank' '这个位置没有可读取的文件，请重新点击，或改用系统文件框。' }
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $cur = $el
    $targetName = ''
    $isListItem = $false
    for ($depth = 0; $depth -lt 14 -and $null -ne $cur; $depth++) {
      try {
        $ct = $cur.Current.ControlType
        if ($ct -eq [System.Windows.Automation.ControlType]::ListItem -or $ct -eq [System.Windows.Automation.ControlType]::DataItem) {
          $targetName = [string]$cur.Current.Name
          $isListItem = $true
          break
        }
        $cur = $walker.GetParent($cur)
      } catch { break }
    }
    if (-not $isListItem -or [string]::IsNullOrWhiteSpace($targetName)) {
      Fail 'blank' '这个位置没有可读取的文件，请重新点击，或改用系统文件框。'
    }
    $target = $targetName.Trim()
    $shell = $null
    try { $shell = New-Object -ComObject Shell.Application } catch { Fail 'resolver-failed' '无法访问资源管理器窗口，请改用系统文件框。' }
    $matches = @()
    $wins = $null
    try { $wins = @($shell.Windows()) } catch { $wins = @() }
    foreach ($w in $wins) {
      $hwnd = [int64]0
      try { $hwnd = [int64]$w.HWND } catch { continue }
      if ($hwnd -ne [int64]$rootHwnd.ToInt64()) { continue }
      $folder = $null
      try { $folder = $w.Document.Folder } catch { $folder = $null }
      if ($null -eq $folder) { continue }
      $items = $null
      try { $items = $folder.Items() } catch { $items = $null }
      if ($null -ne $items) { $matches = Resolve-ShellItems $items $target }
      break
    }
    if ($matches.Count -eq 0) {
      # 兜底：枚举桌面 Shell 命名空间（部分窗口 Folder 对象不可用时）
      Fail 'resolver-failed' '未能在资源管理器中找到该文件，请重新点击，或改用系统文件框。'
    }
    if ($matches.Count -gt 1) { Fail 'ambiguous' '找到多个同名项目，无法确定要读取哪一个，请改用系统文件框。' }
    $m = $matches[0]
    if ([string]::IsNullOrEmpty($m.Path) -or $m.Path.StartsWith('::')) { Fail 'virtual' '这是系统图标或虚拟位置，不是实际文件，请点击一个文档，或改用系统文件框。' $m.Name }
    try { if ([bool]$m.Item.IsFolder) { Fail 'folder' '选中的是文件夹，请点击一个文件，或改用系统文件框。' $m.Name } } catch { }
    $ext = [System.IO.Path]::GetExtension($m.Path)
    if (Test-ShortcutExt $ext) { Fail 'shortcut' '快捷方式和可执行文件暂不支持读取，请点击实际文件，或改用系统文件框。' $m.Name }
    Write-Result @{ ok = $true; path = $m.Path; name = [System.IO.Path]::GetFileName($m.Path); source = 'explorer' }
  }

  if (@('Progman', 'WorkerW', 'SHELLDLL_DefView', 'SysListView32') -contains $rootClass) {
    $target = ''
    $lvs = [PickNative]::FindDesktopListViews()
    foreach ($lv in $lvs) {
      if (-not [PickNative]::PointInWindow($lv, $X, $Y)) { continue }
      $idx = -1; $name = ''; $flags = [uint32]0
      $ok = [PickNative]::GetItemAtPoint($lv, $X, $Y, [ref]$idx, [ref]$name, [ref]$flags)
      if ($ok -and $idx -ge 0 -and -not [string]::IsNullOrWhiteSpace($name)) { $target = $name.Trim(); break }
    }
    if ([string]::IsNullOrWhiteSpace($target)) { Fail 'blank' '这个位置没有可读取的文件，请重新点击，或改用系统文件框。' }
    $shell = $null
    try { $shell = New-Object -ComObject Shell.Application } catch { Fail 'resolver-failed' '无法读取桌面文件列表，请改用系统文件框。' }
    $ns = $null
    try { $ns = $shell.NameSpace('shell:Desktop') } catch { $ns = $null }
    if ($null -eq $ns) { Fail 'resolver-failed' '无法读取桌面文件列表，请改用系统文件框。' }
    $items = $null
    try { $items = $ns.Items() } catch { $items = $null }
    $matches = Resolve-ShellItems $items $target
    if ($matches.Count -eq 0) {
      if (Test-VirtualIconName $target) { Fail 'virtual' '这是系统图标或虚拟位置，不是实际文件，请点击一个文档，或改用系统文件框。' $target }
      Fail 'resolver-failed' '未能在桌面上找到该文件，请改用系统文件框。' $target
    }
    if ($matches.Count -gt 1) { Fail 'ambiguous' '找到多个同名项目，无法确定要读取哪一个，请改用系统文件框。' $target }
    $m = $matches[0]
    if ([string]::IsNullOrEmpty($m.Path) -or $m.Path.StartsWith('::')) { Fail 'virtual' '这是系统图标或虚拟位置，不是实际文件，请点击一个文档，或改用系统文件框。' $m.Name }
    try { if ([bool]$m.Item.IsFolder) { Fail 'folder' '选中的是文件夹，请点击一个文件，或改用系统文件框。' $m.Name } } catch { }
    $ext = [System.IO.Path]::GetExtension($m.Path)
    if (Test-ShortcutExt $ext) { Fail 'shortcut' '快捷方式和可执行文件暂不支持读取，请点击实际文件，或改用系统文件框。' $m.Name }
    Write-Result @{ ok = $true; path = $m.Path; name = [System.IO.Path]::GetFileName($m.Path); source = 'desktop' }
  }

  Fail 'not-file' '请点击桌面或资源管理器中的文件，或改用系统文件框。'
} catch {
  $msg = ''
  try { $msg = [string]$_.Exception.Message } catch { }
  if ($msg.Length -gt 300) { $msg = $msg.Substring(0, 300) }
  Fail 'resolver-failed' ('无法识别点击位置的文件，请重试或改用系统文件框。' + $(if ($msg) { '（' + $msg + '）' } else { '' }))
}
