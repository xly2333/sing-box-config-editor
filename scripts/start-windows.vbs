Option Explicit
Dim WS, FSO, ScriptDir, ProjectDir, ParentDir, ServerPath, WorkDir, Cmd
Set WS  = CreateObject("WScript.Shell")
Set FSO = CreateObject("Scripting.FileSystemObject")

ScriptDir  = FSO.GetParentFolderName(WScript.ScriptFullName)
ProjectDir = FSO.GetParentFolderName(ScriptDir)
If FSO.FileExists(FSO.BuildPath(ScriptDir, "server\server.mjs")) Then
    ProjectDir = ScriptDir
End If
ServerPath = FSO.BuildPath(ProjectDir, "server\server.mjs")
ParentDir  = FSO.GetParentFolderName(ProjectDir)

If WScript.Arguments.Count > 0 Then
    WorkDir = WScript.Arguments(0)
ElseIf FSO.FileExists(FSO.BuildPath(ProjectDir, "config.json")) Then
    WorkDir = ProjectDir
ElseIf ParentDir <> "" And FSO.FileExists(FSO.BuildPath(ParentDir, "config.json")) Then
    WorkDir = ParentDir
Else
    WorkDir = ProjectDir
End If

WorkDir = Replace(WorkDir, """", "")
If Right(WorkDir, 1) = "\" Then
    WorkDir = WorkDir & "."
End If

Cmd = "node.exe """ & ServerPath & """ --dir """ & WorkDir & """ --port 9099"
On Error Resume Next
WS.Run Cmd, 0, False
If Err.Number <> 0 Then
    MsgBox "Failed to launch node.exe. Please ensure Node.js 18+ is installed and in PATH." & vbCrLf & Err.Description, vbExclamation, "sing-box Config Editor"
    WScript.Quit 1
End If
On Error GoTo 0
WScript.Sleep 1000
WS.Run "rundll32 url.dll,FileProtocolHandler http://127.0.0.1:9099", 1, False
