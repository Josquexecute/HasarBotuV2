import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

export type Paw = 'left' | 'right'

// Windows provides only the latest activity time. No keyboard codes or text are read.
const source = `
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public static class CatTyping {
  [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint Size, Time; }
  [StructLayout(LayoutKind.Sequential)] struct Point { public int X, Y; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput value);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int button);
  delegate IntPtr MouseHook(int code, IntPtr message, IntPtr data);
  [DllImport("user32.dll", SetLastError=true)] static extern IntPtr SetWindowsHookEx(int type, MouseHook callback, IntPtr module, uint thread);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
  [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);

  static int Buttons() {
    return ((GetAsyncKeyState(1) & 0x8000) != 0 ? 1 : 0) |
      ((GetAsyncKeyState(2) & 0x8000) != 0 ? 2 : 0) |
      ((GetAsyncKeyState(4) & 0x8000) != 0 ? 4 : 0) |
      ((GetAsyncKeyState(5) & 0x8000) != 0 ? 8 : 0) |
      ((GetAsyncKeyState(6) & 0x8000) != 0 ? 16 : 0);
  }

  public static void Run(int parentId, bool externalTyping) {
    using (var parent = Process.GetProcessById(parentId)) {
      var input = new LastInput { Size = 8 };
      GetLastInputInfo(ref input);
      uint previousTime = input.Time;
      Point previousPoint;
      bool previousCursorKnown = GetCursorPos(out previousPoint);
      int previousButtons = 0;
      int wheel = 0;
      bool left = false;
      MouseHook callback = (code, message, data) => {
        if (code >= 0 && message.ToInt64() == 0x020A) {
          // Read only the signed wheel delta from MSLLHOOKSTRUCT.mouseData.
          wheel = Math.Sign(Marshal.ReadInt16(data, 10));
        }
        return CallNextHookEx(IntPtr.Zero, code, message, data);
      };
      var hook = SetWindowsHookEx(14, callback, GetModuleHandle(null), 0);
      if (hook == IntPtr.Zero) Console.WriteLine("wheel-unavailable");
      using (var timer = new Timer { Interval = 12 }) {
        timer.Tick += (sender, args) => {
          if (parent.HasExited) { Application.ExitThread(); return; }
          Point point;
          bool cursorKnown = GetCursorPos(out point);
          bool active = cursorKnown && GetForegroundWindow() != IntPtr.Zero;
          int buttons = active ? Buttons() : 0;
          if (buttons != previousButtons) {
            Console.WriteLine("mouse:" + buttons);
            Console.Out.Flush();
          }
          int scrolled = wheel;
          wheel = 0;
          if (scrolled != 0) {
            Console.WriteLine(scrolled > 0 ? "wheel:up" : "wheel:down");
            Console.Out.Flush();
          }
          if (externalTyping && GetLastInputInfo(ref input) && input.Time != previousTime) {
            if (scrolled == 0 && active && previousCursorKnown && point.X == previousPoint.X &&
                point.Y == previousPoint.Y && buttons == previousButtons) {
              left = !left;
              Console.WriteLine(left ? "left" : "right");
              Console.Out.Flush();
            }
            previousTime = input.Time;
          }
          previousButtons = buttons;
          previousPoint = point;
          previousCursorKnown = cursorKnown;
        };
        timer.Start();
        try { Application.Run(); }
        finally {
          timer.Stop();
          if (hook != IntPtr.Zero) UnhookWindowsHookEx(hook);
          GC.KeepAlive(callback);
        }
      }
    }
  }
}
`

export function listenForCatInput(externalTyping: boolean, send: (paw: Paw) => void, mouse: (buttons: number) => void, wheel: (direction: -1 | 1) => void): () => void {
  const script = `$ErrorActionPreference = 'Stop'\nAdd-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'\n${source}\n'@\n[CatTyping]::Run(${process.pid}, $${externalTyping})`
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Mta', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
  })
  const output = createInterface({ input: child.stdout })
  let stopped = false
  output.on('line', line => {
    if (stopped) return
    if (line === 'left' || line === 'right') send(line)
    else if (/^mouse:(?:[0-9]|[12][0-9]|3[01])$/.test(line)) mouse(Number(line.slice(6)))
    else if (line === 'wheel:up' || line === 'wheel:down') wheel(line === 'wheel:up' ? -1 : 1)
    else if (line === 'wheel-unavailable') console.warn('Cat mouse wheel observer could not start')
  })
  child.on('error', () => { if (!stopped) console.warn('Cat typing observer could not start') })
  child.on('exit', code => { if (!stopped && code !== 0) console.warn('Cat typing observer stopped unexpectedly') })
  return () => { stopped = true; output.close(); child.kill() }
}
