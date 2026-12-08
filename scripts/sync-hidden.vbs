' sync-hidden.vbs —— 无窗口运行一次不良单同步
'
' 为什么需要它：Windows 11 默认终端是 Windows Terminal，Node 的 windowsHide
' 挡不住它抢控制台；每 10 分钟闪一个黑窗没法用。wscript.exe 是 GUI 子系统，
' 配合 Run 的窗口样式 0 才能真正静默。
'
' 为什么带候选列表：本机没装系统级 Node，当前只有 WorkBuddy 内置的一份
' （C:\Users\demo\.workbuddy\binaries\node\versions\<版本>\node.exe，版本号会随升级变）。
' 所以按「系统 Node → 内置 Node 各版本 → PATH 里的 node」顺序找，找不到就静默退出。

Dim fso, sh, dir, script, nodeExe, list, i, vbsDir

Set fso = CreateObject("Scripting.FileSystemObject")
Set sh  = CreateObject("WScript.Shell")

vbsDir = fso.GetParentFolderName(WScript.ScriptFullName)   ' ...\scripts
dir    = fso.GetParentFolderName(vbsDir)                   ' ...\quality-ncr
script = vbsDir & "\sync-cron.mjs"

list = Array( _
  "C:\Program Files\nodejs\node.exe", _
  "C:\Program Files (x86)\nodejs\node.exe" _
)

nodeExe = ""
For i = 0 To UBound(list)
  If fso.FileExists(list(i)) Then
    nodeExe = list(i)
    Exit For
  End If
Next

' 内置 Node：扫各版本目录，取第一个存在的
If nodeExe = "" Then
  Dim vroot, sub
  vroot = "C:\Users\demo\.workbuddy\binaries\node\versions"
  If fso.FolderExists(vroot) Then
    For Each sub In fso.GetFolder(vroot).SubFolders
      If fso.FileExists(sub.Path & "\node.exe") Then
        nodeExe = sub.Path & "\node.exe"
        Exit For
      End If
    Next
  End If
End If

If nodeExe = "" Then nodeExe = "node"   ' 最后兜底，靠计划任务继承的 PATH

sh.CurrentDirectory = dir
sh.Run """" & nodeExe & """ """ & script & """ ncr", 0, False
