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

' Use Node's JSON and Windows path handling, including escaped Unicode and UNC paths.
' Pass paths as process environment values so they never become JavaScript source.
Dim Env, Probe, Status, Attempt
Set Env = WS.Environment("Process")
Env("SBEDIT_PROJECT") = ProjectDir
Env("SBEDIT_EXPECTED") = FSO.GetAbsolutePathName(WorkDir)
Probe = "node.exe -e ""const path=require('path'),http=require('http');" & _
    "const {SBEDIT_PROJECT:root,SBEDIT_EXPECTED:expected}=process.env;" & _
    "const version='v'+require(path.join(root,'package.json')).version;" & _
    "const canonical=p=>path.resolve(p).toLowerCase();" & _
    "setTimeout(()=>process.exit(3),3000);" & _
    "http.get('http://127.0.0.1:9099/api/env?probe=identity',r=>{" & _
    "if(r.statusCode!==200)process.exit(3);" & _
    "let text='';r.setEncoding('utf8');r.on('data',s=>{text+=s;if(text.length>1048576)process.exit(3)});" & _
    "r.on('end',()=>{try{const env=JSON.parse(text);" & _
    "if(env.adapter!=='http')process.exit(3);if(env.backend!=='node-portable')process.exit(3);" & _
    "if(env.version!==version)process.exit(3);" & _
    "if(!path.isAbsolute(env.workDir))process.exit(3);" & _
    "process.exit(canonical(env.workDir)===canonical(expected)?0:2)" & _
    "}catch{process.exit(3)}})}).on('error',e=>process.exit(e.code==='ECONNREFUSED'?4:3));"""

Function RunHidden(Command, Wait)
    On Error Resume Next
    RunHidden = WS.Run(Command, 0, Wait)
    If Err.Number <> 0 Then
        MsgBox "Failed to launch node.exe. Check Node.js 18+ and PATH.", vbExclamation, "sing-box Config Editor"
        WScript.Quit 1
    End If
    On Error GoTo 0
End Function

Status = RunHidden(Probe, True)
If Status = 4 Then
    Cmd = "node.exe """ & ServerPath & """ --dir """ & WorkDir & """ --port 9099"
    Call RunHidden(Cmd, False)
    For Attempt = 1 To 30
        WScript.Sleep 150
        Status = RunHidden(Probe, True)
        If Status <> 4 Then Exit For
    Next
End If

If Status <> 0 Then
    If Status = 2 Then
        MsgBox "Port 9099 is editing another folder. Close that instance first.", vbExclamation, "sing-box Config Editor"
    Else
        MsgBox "Could not verify the editor and version on port 9099.", vbExclamation, "sing-box Config Editor"
    End If
    WScript.Quit Status
End If
WS.Run "rundll32 url.dll,FileProtocolHandler http://127.0.0.1:9099", 1, False
