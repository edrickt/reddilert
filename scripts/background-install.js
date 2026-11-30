#!/usr/bin/env node
// Cross-platform launcher for the Reddilert background installers.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The script lives in <repo>/scripts, so the repo root is two levels up.
const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

const USAGE = `Usage: node scripts/background-install.js <command>

Install or remove Reddilert's background app for the current platform.

Commands:
  install     Install and start the background app
  uninstall   Remove the background app and its autostart entry
  --help      Show this help

Uninstalling keeps data/ and the logs. The platform scripts can also be run
directly from the repository root:

  macOS    bash scripts/install-macos.sh [--no-start]
           bash scripts/uninstall-macos.sh
  Windows  powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\\install-windows.ps1
           powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\\uninstall-windows.ps1
  Linux    bash scripts/install-linux.sh [--linger]
           bash scripts/uninstall-linux.sh
`;

const command = process.argv[2];

if (command === '--help' || command === '-h' || command === 'help') {
  process.stdout.write(USAGE);
  process.exit(0);
}

if (command !== 'install' && command !== 'uninstall') {
  process.stderr.write(
    (command ? `Unknown command: ${command}\n\n` : 'Missing command.\n\n') + USAGE,
  );
  process.exit(1);
}

// Absolute paths keep the scripts working from any cwd; the installers resolve
// the repository from their own location as well.
function resolveInstaller() {
  switch (process.platform) {
    case 'darwin':
      return {
        command: 'bash',
        args: [join(repoRoot, 'scripts', `${command}-macos.sh`)],
      };
    case 'linux':
      return {
        command: 'bash',
        args: [join(repoRoot, 'scripts', `${command}-linux.sh`)],
      };
    case 'win32':
      return {
        command: 'powershell.exe',
        args: [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          join(repoRoot, 'scripts', `${command}-windows.ps1`),
        ],
      };
    default:
      return null;
  }
}

const installer = resolveInstaller();

if (!installer) {
  process.stderr.write(
    `Unsupported platform: ${process.platform}\n\n${USAGE}`,
  );
  process.exit(1);
}

const child = spawn(installer.command, installer.args, {
  cwd: repoRoot,
  stdio: 'inherit',
});

child.on('error', (error) => {
  process.stderr.write(
    `Could not start ${installer.command}: ${error.message}\n`,
  );
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
