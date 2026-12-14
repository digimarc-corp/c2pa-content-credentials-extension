// logger.js - Shared logging utility for Chrome Extensions

const Logger = (() => {
  const LOG_LEVELS = {
    TRACE: 0,
    DEBUG: 1,
    INFO: 2,
    WARN: 3,
    ERROR: 4,
    SILENT: 5,
  };

  // Set the initial log level based on the environment variable (default to DEBUG if not set)
  let currentLogLevel = LOG_LEVELS[process.env.LOG_LEVEL || 'DEBUG'];

  const formatValue = (value) => {
    if (typeof value === 'string') return value;

    const ancestors = [];
    try {
      const formatted = JSON.stringify(value, function formatLogValue(key, current) {
        if (typeof current === 'bigint') return `${current}n`;
        if (current instanceof Error) {
          return { name: current.name, message: current.message, stack: current.stack };
        }
        if (current && typeof current === 'object') {
          while (ancestors.length && ancestors[ancestors.length - 1] !== this) {
            ancestors.pop();
          }
          if (ancestors.includes(current)) return '[Circular]';
          ancestors.push(current);
        }
        return current;
      });
      return formatted === undefined ? String(value) : formatted;
    } catch (error) {
      // eslint-disable-next-line no-console
      console.warn('[Logger] Could not format log context', error);
      return '[Unserializable log value]';
    }
  };

  const log = (level, message, ...optionalParams) => {
    if (LOG_LEVELS[level] >= currentLogLevel) {
      const timestamp = new Date().toISOString();
      const details = [message, ...optionalParams].map(formatValue).join(' ');
      // eslint-disable-next-line no-console
      console[level.toLowerCase()](`[${timestamp}] [${level}] ${details}`);
    }
  };

  return {
    setLevel: (level) => {
      if (Object.values(LOG_LEVELS).includes(level)) {
        currentLogLevel = level;
      } else {
        // eslint-disable-next-line no-console
        console.warn(`[Logger] Invalid log level: ${level}`);
      }
    },
    trace: (message, ...optionalParams) => log('TRACE', message, ...optionalParams),
    debug: (message, ...optionalParams) => log('DEBUG', message, ...optionalParams),
    info: (message, ...optionalParams) => log('INFO', message, ...optionalParams),
    warn: (message, ...optionalParams) => log('WARN', message, ...optionalParams),
    error: (message, ...optionalParams) => log('ERROR', message, ...optionalParams),
    LOG_LEVELS,
  };
})();

export default Logger;
