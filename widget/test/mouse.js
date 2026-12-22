// The mouse of Windows itself. The one of the tests is not enough to drag something while its
// window changes: Windows then tells the page where the real one is, with no button pressed.
import { spawn } from 'node:child_process';

const SETUP = `Add-Type 'using System; using System.Runtime.InteropServices; public class M {
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e); }'; [void][M]::SetProcessDPIAware()`.replaceAll('\n', ' ');

/** @returns {Promise<{move: (x: number, y: number) => Promise, down: () => Promise, up: () => Promise, close: () => void}>} in pixels of the screen */
export async function systemMouse() {
  const shell = spawn('powershell', ['-NoProfile', '-Command', '-'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const run = (command) => new Promise((resolve) => {
    shell.stdout.once('data', () => resolve());
    shell.stdin.write(`${command}; 'ok'\n`);
  });
  await run(SETUP);
  return {
    move: (x, y) => run(`[void][M]::SetCursorPos(${Math.round(x)}, ${Math.round(y)})`),
    down: () => run('[M]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)'),
    up: () => run('[M]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)'),
    close: () => shell.kill(),
  };
}
