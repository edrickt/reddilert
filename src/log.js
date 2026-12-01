const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger(level = 'info') {
  const threshold = LEVELS[level] ?? LEVELS.info;
  const emit = (name, args, force = false) => {
    if (!force && LEVELS[name] < threshold) return;
    const line = `${new Date().toISOString()} ${name.toUpperCase()}`;
    if (name === 'debug') console.log(line, ...args);
    else console[name](line, ...args);
  };
  return {
    debug: (...args) => emit('debug', args),
    info: (...args) => emit('info', args),
    warn: (...args) => emit('warn', args),
    error: (...args) => emit('error', args),
    // Lifecycle lines that supervisors wait for (the macOS menu bar app and the
    // Windows tray poll for these). LOG_LEVEL controls diagnostics, not startup.
    always: (...args) => emit('info', args, true),
  };
}
