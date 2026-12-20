export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogContext {
  requestId?: string;
  [key: string]: unknown;
}

const SERVICE_NAME = process.env.SERVICE_NAME || 'ipredict-backend';

const REDACTED = '[REDACTED]';

const SENSITIVE_KEY_PATTERN = /(authorization|cookie|secret|password|passwd|token|api[-_]?key|apikey|signature|x-oracle-signature|private[-_]?key|credential)/i;

function redactValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (depth > 5) return '[TRUNCATED]';
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = REDACTED;
      } else {
        out[key] = redactValue(val, depth + 1);
      }
    }
    return out;
  }
  return value;
}

function serialize(level: LogLevel, msg: string, context: LogContext = {}): string {
  const { requestId, ...rest } = context;
  const entry: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level,
    service: SERVICE_NAME,
    requestId: requestId || null,
    msg,
  };
  const redacted = redactValue(rest) as Record<string, unknown>;
  for (const [key, val] of Object.entries(redacted)) {
    if (entry[key] === undefined) {
      entry[key] = val;
    }
  }
  return JSON.stringify(entry);
}

function write(level: LogLevel, msg: string, context?: LogContext): void {
  const line = serialize(level, msg, context);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  debug: (msg: string, context?: LogContext) => write('debug', msg, context),
  info: (msg: string, context?: LogContext) => write('info', msg, context),
  warn: (msg: string, context?: LogContext) => write('warn', msg, context),
  error: (msg: string, context?: LogContext) => write('error', msg, context),
};

export default logger;
