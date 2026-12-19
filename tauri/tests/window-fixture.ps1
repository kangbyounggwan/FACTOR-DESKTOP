# Only operate on windows owned by the specific, newly spawned test binary.
param(
  [Parameter(Mandatory)][int]$ProcessId,
  [Parameter(Mandatory)][string]$TestExecutable,
  [long]$WorkspaceHandle=0,
  [ValidateSet('CloseReport','CloseWorkspace','RejectLocal','AcceptLocal','WaitLocal','ClosedLocal','WindowState','RestoreWorkspace')][string]$Action
)
$ErrorActionPreference='Stop'
$target = Get-Process -Id $ProcessId -ErrorAction Stop
if ($target.Path -ne (Resolve-Path -LiteralPath $TestExecutable).Path) {throw 'Wrong test process'}
if ($Action -in 'WindowState','RestoreWorkspace') {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FactorWindowState {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X,Y; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr window, ref Point pt);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr window);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int mode);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint owner);
}
'@
  # When the frame is minimized .NET may return WebView2's small helper
  # instead. Reuse the original handle and verify the PID for every action.
  $hwnd=if($WorkspaceHandle){[IntPtr]$WorkspaceHandle}else{$target.MainWindowHandle}
  $ownerId=[uint32]0
  if (!$hwnd -or ![FactorWindowState]::GetWindowThreadProcessId($hwnd,[ref]$ownerId) -or $ownerId -ne $ProcessId) { throw 'No test frame' }
  if ($Action -eq 'RestoreWorkspace') {
    if (![FactorWindowState]::IsIconic($hwnd)) {throw 'Expected minimized test frame'}
    [void][FactorWindowState]::ShowWindowAsync($hwnd,9)
    exit 0
  }
  $rect=New-Object 'FactorWindowState+Rect'
  $pt=New-Object 'FactorWindowState+Point'
  if (![FactorWindowState]::GetWindowRect($hwnd,[ref]$rect) -or ![FactorWindowState]::ClientToScreen($hwnd,[ref]$pt)) { throw 'Unable to read frame' }
  [pscustomobject]@{
    handle=$hwnd.ToInt64()
    maximized=[FactorWindowState]::IsZoomed($hwnd)
    minimized=[FactorWindowState]::IsIconic($hwnd)
    topInset=$pt.Y-$rect.Top
    sideInset=$pt.X-$rect.Left
    width=$rect.Right-$rect.Left
    height=$rect.Bottom-$rect.Top
  } | ConvertTo-Json -Compress
  exit 0
}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -Namespace FactorWindowTest -Name NativeTestButton -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll", SetLastError=true)] public static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);'
$elements=[Windows.Automation.AutomationElement]
$filter=New-Object Windows.Automation.PropertyCondition($elements::ProcessIdProperty, $ProcessId)
$limit=[DateTime]::UtcNow.AddSeconds(7)
$tree=[Windows.Automation.TreeScope]
do {
  $roots=$elements::RootElement.FindAll($tree::Children,$filter)
  $windows=@($roots)
  $owned = New-Object Windows.Automation.PropertyCondition($elements::NameProperty,'FACTOR · MCP 실행 확인')
  foreach ($root in $roots){
    $windows+= @($root.FindAll($tree::Descendants,$owned) | Where-Object { $_.Current.ProcessId -eq $ProcessId })
  }
  if ($Action -eq 'ClosedLocal' -and !($windows | Where-Object { $_.Current.Name -eq 'FACTOR · MCP 실행 확인' })) {exit 0}
  foreach($item in $windows) {
    $title=$item.Current.Name
    if (($Action -eq 'CloseReport' -and $title -like '*FACTOR*리포트*') -or
        ($Action -eq 'CloseWorkspace' -and $title -match '^FACTOR (Seohan Verify|Cloud)$')) {
      $item.GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern).Close()
      exit 0
    }
    if ($Action -in 'RejectLocal','AcceptLocal','WaitLocal' -and $title -eq 'FACTOR · MCP 실행 확인') {
      if($item.Current.ClassName -ne '#32770' -or $item.Current.ProcessId -ne $ProcessId){continue}
      # Waiting observes only this fixture's native window. Never issue a
      # button press until the displayed target and arguments are verified.
      if($Action -eq 'WaitLocal'){exit 0}
      $dialog=$elements::FromHandle([IntPtr]$item.Current.NativeWindowHandle)
      $controls=$dialog.FindAll($tree::Descendants,[Windows.Automation.Condition]::TrueCondition)
      # DirectUI first exposes a container. Wait until it publishes its content,
      # footer and buttons before validating the exact local sample target.
      $ids=@($controls | ForEach-Object {$_.Current.AutomationId})
      if ('ContentText' -notin $ids -or 'FootnoteText' -notin $ids -or 'CommandButton_7' -notin $ids) {continue}
      $text=($controls | ForEach-Object { $_.Current.Name }) -join ' '
      # The only permitted fixture is the same local test EXE in built-in sample mode.
      if (!$text.Contains($target.Path) -or !$text.Contains('["--production-mcp"]') -or $text.Contains('https://') -or !$text.Contains("남은 시간")) {throw ('Not the local calculation fixture, fields ' + ($controls | ForEach-Object { $_.Current.AutomationId + ' ' + $_.Current.ClassName + ' ' + $_.Current.Name.Length } | Out-String))}
      $buttonId=if ($Action -eq 'AcceptLocal') {'CommandButton_6'} else {'CommandButton_7'}
      $control=$controls | Where-Object { $_.Current.AutomationId -eq $buttonId -and $_.Current.ClassName -eq 'CCPushButton' -and $_.Current.ProcessId -eq $ProcessId } | Select-Object -First 1
      if (!$control) {
        $found=$controls | ForEach-Object { $_.Current.AutomationId + ' ' + $_.Current.ClassName }
        throw ('Test confirmation control unavailable ' + ($found -join ', '))
      }
      if (!$control.Current.IsEnabled) {continue}
      # DirectUI task dialog buttons may lack InvokePattern. This process and
      # command were checked above, and only the local sample is permitted.
      $pattern=$null
      if($control.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)){
        $pattern.Invoke()
      } else {
        $code=if ($Action -eq 'AcceptLocal') {6} else {7}
        if(!$item.Current.NativeWindowHandle -or ![FactorWindowTest.NativeTestButton]::PostMessage([IntPtr]$item.Current.NativeWindowHandle,1126,[IntPtr]$code,[IntPtr]::Zero)){throw 'Task dialog button unavailable'}
      }
      exit 0
    }
  }
  Start-Sleep -Milliseconds 100
} while([DateTime]::UtcNow -lt $limit)
$found=$windows | ForEach-Object { $_.Current.ClassName + ' ' + $_.Current.Name }
throw "Missing $Action on test process $ProcessId, found $found with controls $ids"
