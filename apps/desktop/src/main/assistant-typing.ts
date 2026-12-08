import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

export type Paw = 'left' | 'right'

// UIA provides an event without the changed text. Do not query Value or GetText.
const source = `
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

public static class CatTyping {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int button);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint param, out int value, uint flags);
  static readonly object gate = new object();
  static AutomationElement subscribed;
  static IntPtr foreground;
  static long last;
  static bool left;
  static AutomationEventHandler changed = Changed;

  static bool AnimationsEnabled() {
    const uint GetClientAreaAnimation = 0x1042;
    int animations;
    return SystemParametersInfo(GetClientAreaAnimation, 0, out animations, 0) && animations != 0;
  }

  static AutomationElement Editable(IntPtr window, string app, uint pid) {
    var field = AutomationElement.FocusedElement;
    if (field == null || field.Current.ProcessId != pid ||
        !Equals(field.GetCurrentPropertyValue(AutomationElement.IsPasswordProperty, true), false) ||
        !field.Current.HasKeyboardFocus || !field.Current.IsEnabled) return null;
    var control = field.Current.ControlType;
    if (app == "WINWORD" ? control != ControlType.Document
                         : control != ControlType.Edit && control != ControlType.Document) return null;
    // Browser chrome (including the omnibox) is outside the page document.
    bool inDocument = control == ControlType.Document;
    for (var element = TreeWalker.RawViewWalker.GetParent(field); element != null; element = TreeWalker.RawViewWalker.GetParent(element)) {
      if (Equals(element.GetCurrentPropertyValue(AutomationElement.IsPasswordProperty, true), true)) return null;
      if (element.Current.ControlType == ControlType.Document) inDocument = true;
      if (element.Current.NativeWindowHandle == window.ToInt64()) break;
    }
    if (app != "WINWORD" && app != "NOTEPAD" && !inDocument) return null;
    object text, value;
    if (!field.TryGetCurrentPattern(TextPattern.Pattern, out text)) return null;
    if (field.TryGetCurrentPattern(ValuePattern.Pattern, out value))
      return ((ValuePattern)value).Current.IsReadOnly ? null : field;
    return Equals(((TextPattern)text).DocumentRange.GetAttributeValue(TextPattern.IsReadOnlyAttribute), false) ? field : null;
  }

  static AutomationElement Current(IntPtr window) {
    if (window == IntPtr.Zero || !AnimationsEnabled()) return null;
    uint pid;
    GetWindowThreadProcessId(window, out pid);
    if (pid == 0) return null;
    using (var process = Process.GetProcessById((int)pid)) {
      var app = process.ProcessName.ToUpperInvariant();
      if (app != "WINWORD" && app != "NOTEPAD" && app != "BRAVE" && app != "CHROME" && app != "MSEDGE" && app != "FIREFOX") return null;
      return Editable(window, app, pid);
    }
  }

  static void Changed(object sender, AutomationEventArgs args) {
    lock (gate) {
      try {
        if (subscribed == null || !subscribed.Equals(sender) || GetForegroundWindow() != foreground) return;
        var now = Stopwatch.GetTimestamp();
        if (now - last < Stopwatch.Frequency / 20 || !subscribed.Equals(Current(foreground)) ||
            GetForegroundWindow() != foreground) return;
        last = now;
        left = !left;
        Console.WriteLine(left ? "left" : "right");
        Console.Out.Flush();
      } catch (Exception) { /* Unavailable or unverified providers produce no signal. */ }
    }
  }

  static void WatchMouse(Process parent) {
    int previous = 0;
    while (!parent.HasExited) {
      // Only mouse buttons are read. Keyboard observation remains text-change based.
      int buttons = GetForegroundWindow() == IntPtr.Zero ? 0 :
        ((GetAsyncKeyState(1) & 0x8000) != 0 ? 1 : 0) |
        ((GetAsyncKeyState(2) & 0x8000) != 0 ? 2 : 0) |
        ((GetAsyncKeyState(4) & 0x8000) != 0 ? 4 : 0) |
        ((GetAsyncKeyState(5) & 0x8000) != 0 ? 8 : 0) |
        ((GetAsyncKeyState(6) & 0x8000) != 0 ? 16 : 0);
      if (buttons != previous) {
        previous = buttons;
        Console.WriteLine("mouse:" + buttons);
        Console.Out.Flush();
      }
      Thread.Sleep(16);
    }
  }

  public static void Run(int parentId, bool externalTyping) {
    using (var parent = Process.GetProcessById(parentId)) {
      var mouse = new Thread(() => WatchMouse(parent));
      mouse.IsBackground = true;
      mouse.Start();
      if (!externalTyping) { mouse.Join(); return; }
      bool animationsWereEnabled = true;
      while (!parent.HasExited) {
        bool animations = AnimationsEnabled();
        if (!animations && animationsWereEnabled) {
          Console.WriteLine("motion-disabled");
          Console.Out.Flush();
        }
        animationsWereEnabled = animations;
        AutomationElement next = null;
        var window = GetForegroundWindow();
        try { if (animations) next = Current(window); } catch (Exception) { }
        AutomationElement previous;
        lock (gate) {
          previous = subscribed;
          if (window != foreground || !Equals(next, previous)) subscribed = null;
          else previous = null;
        }
        if (previous != null) {
          try { Automation.RemoveAutomationEventHandler(TextPattern.TextChangedEvent, previous, changed); }
          catch (ElementNotAvailableException) { }
        }
        if (next != null && subscribed == null) {
          try {
            Automation.AddAutomationEventHandler(TextPattern.TextChangedEvent, next, TreeScope.Element, changed);
            lock (gate) { foreground = window; subscribed = next; last = Stopwatch.GetTimestamp(); }
          } catch (Exception) { }
        }
        Thread.Sleep(125);
      }
    }
  }
}`

export function listenForCatInput(externalTyping: boolean, send: (paw: Paw) => void, mouse: (buttons: number) => void, cancel: () => void): () => void {
  const script = `$ErrorActionPreference = 'Stop'\nAdd-Type -TypeDefinition @'\n${source}\n'@ -ReferencedAssemblies UIAutomationClient,UIAutomationTypes,WindowsBase\n[CatTyping]::Run(${process.pid}, $${externalTyping})`
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Mta', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
  })
  const output = createInterface({ input: child.stdout })
  let stopped = false
  output.on('line', line => {
    if (stopped) return
    if (line === 'left' || line === 'right') send(line)
    else if (/^mouse:(?:[0-9]|[12][0-9]|3[01])$/.test(line)) mouse(Number(line.slice(6)))
    else if (line === 'motion-disabled') cancel()
  })
  child.on('error', () => { if (!stopped) console.warn('Cat typing observer could not start') })
  child.on('exit', code => { if (!stopped && code !== 0) console.warn('Cat typing observer stopped unexpectedly') })
  return () => { stopped = true; output.close(); child.kill() }
}
