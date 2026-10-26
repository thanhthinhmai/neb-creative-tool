@echo off
rem Leave the Remote Desktop session WITHOUT stopping the desktop the worker uses.
rem Closing the RDP window leaves the session "disconnected": Windows may stop drawing
rem it, and Chrome windows of Flow / ChatGPT can stall. This hands the session to the
rem console instead, so it keeps running as if a screen were attached.
rem Run it as Administrator from inside the RDP session (it ends the RDP connection).
for /f "skip=1 tokens=3" %%s in ('query user %USERNAME%') do (
  %windir%\System32\tscon.exe %%s /dest:console
)
