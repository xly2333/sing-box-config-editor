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
ElseIf FSO.FileExists(FSO.BuildPath(ParentDir, "config.json")) Then
    WorkDir = ParentDir
Else
    WorkDir = ProjectDir
End If

Cmd = "node.exe """ & ServerPath & """ --dir """ & WorkDir & """ --port 9099"
WS.Run Cmd, 0, False
WScript.Sleep 700
WS.Run "rundll32 url.dll,FileProtocolHandler http://127.0.0.1:9099", 1, False
