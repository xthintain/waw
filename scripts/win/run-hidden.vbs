' 无窗口启动 WAW 服务（计划任务 WAW-Agent-Stack 的操作对象）
' 仓库根由脚本自身位置反推（scripts\win\ -> ..\..），不再写死路径；
' node 依次尝试 %ProgramFiles%\nodejs\node.exe、%ProgramFiles(x86)% 和 PATH。
' 都找不到时写 logs\win\run-hidden.log 后退出（不弹窗，避免静默失败无迹可查）。
Option Explicit

Dim fso, sh
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

Dim here, root, winDir, logFile
here = fso.GetParentFolderName(WScript.ScriptFullName)
root = fso.GetParentFolderName(fso.GetParentFolderName(here))
winDir = fso.BuildPath(root, "logs\win")
EnsureDir winDir
logFile = fso.BuildPath(winDir, "run-hidden.log")

Dim nodeExe, serviceScript
nodeExe = FindNode()
If nodeExe = "" Then
  WriteLog logFile, "node.exe not found under %ProgramFiles%\nodejs or on PATH; cannot start WAW"
  WScript.Quit 1
End If

serviceScript = fso.BuildPath(here, "waw-service.mjs")
If Not fso.FileExists(serviceScript) Then
  WriteLog logFile, "missing " & serviceScript
  WScript.Quit 1
End If

sh.CurrentDirectory = root
sh.Run Quote(nodeExe) & " " & Quote(serviceScript), 0, False
WriteLog logFile, "started " & nodeExe & " " & serviceScript

Sub EnsureDir(target)
  If fso.FolderExists(target) Then Exit Sub
  Dim parent
  parent = fso.GetParentFolderName(target)
  If parent <> "" Then
    If Not fso.FolderExists(parent) Then EnsureDir parent
  End If
  fso.CreateFolder target
End Sub

Function Quote(value)
  Quote = """" & value & """"
End Function

Sub WriteLog(file, message)
  Dim handle
  On Error Resume Next
  Set handle = fso.OpenTextFile(file, 8, True)
  If Err.Number = 0 Then
    handle.WriteLine Now & " " & message
    handle.Close
  End If
  On Error GoTo 0
End Sub

Function FindNode()
  Dim candidates, i
  candidates = Array( _
    fso.BuildPath(sh.ExpandEnvironmentStrings("%ProgramFiles%"), "nodejs\node.exe"), _
    fso.BuildPath(sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%"), "nodejs\node.exe"))
  For i = 0 To UBound(candidates)
    If fso.FileExists(candidates(i)) Then
      FindNode = candidates(i)
      Exit Function
    End If
  Next

  Dim parts, j, candidate
  parts = Split(sh.ExpandEnvironmentStrings("%PATH%"), ";")
  For j = 0 To UBound(parts)
    If parts(j) <> "" Then
      candidate = fso.BuildPath(parts(j), "node.exe")
      If fso.FileExists(candidate) Then
        FindNode = candidate
        Exit Function
      End If
    End If
  Next
  FindNode = ""
End Function
