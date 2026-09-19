' 无窗口启动 WAW 服务（计划任务 WAW-Agent-Stack 的操作对象）
' node 路径取自 nvm4w 当前版本软链，换 Node 版本无需改此文件
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "D:\gitRepo\web-agent"
sh.Run """C:\nvm4w\nodejs\node.exe"" ""D:\gitRepo\web-agent\scripts\win\waw-service.mjs""", 0, False
