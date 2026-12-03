' Starts the EdgeAI launcher with no window (used by the "EdgeAI Platform" logon task).
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)))
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = root
sh.Environment("PROCESS")("PYTHONUTF8") = "1"
If Not fso.FolderExists(root & "\logs") Then fso.CreateFolder(root & "\logs")
sh.Run "cmd /c start.bat > logs\launcher.log 2>&1", 0, False
