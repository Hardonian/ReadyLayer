/**
 * Structured Logging
 *
 * JSON-formatted logs with request IDs, context, and automatic redaction of
 * sensitive headers, credentials, tokens, and environment secrets.
 */

import pino from 'pino';

// Use pino's Bindings type for compatibility
type Bindings = Record<string, unknown>;

export interface LogContext extends Bindings {
  requestId?: string;
  userId?: string;
  organizationId?: string;
  repositoryId?: string;
}

const LOG_REDACT_PATHS: string[] = [
  'authorization',
  'Authorization',
  'cookie',
  'Cookie',
  'set-cookie',
  'password',
  'passwd',
  'secret',
  'token',
  'apiKey',
  'api_key',
  'accessToken',
  'access_token',
  'refreshToken',
  'refresh_token',
  'privateKey',
  'private_key',
  'webhookSecret',
  'webhook_secret',
  'DATABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'STRIPE_SECRET_KEY',
  'READY_LAYER_MASTER_KEY',
  '*.authorization',
  '*.Authorization',
  '*.cookie',
  '*.password',
  '*.secret',
  '*.token',
  '*.apiKey',
  '*.accessToken',
  '*.refreshToken',
  '*.privateKey',
  '*.webhookSecret',
  'headers.authorization',
  'headers.cookie',
  'headers["x-api-key"]',
  'headers["x-gitlab-token"]',
  'headers["x-hub-signature"]',
  'headers["x-hub-signature-256"]',
  'headers["stripe-signature"]',
  'headers["x-readylayer-webhook-token"]',
  'req.headers.authorization',
  'req.headers.cookie',
];

const INLINE_SECRET_PATTERNS: RegExp[] = [
  /\b(?:sk|ghp|gho|ghu|ghs|glpat|xox[baprs]|whsec)[-_A-Za-z0-9]{12,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*\b/g,
  /(?:postgresql|postgres|mysql|redis|mongodb)(?:\+[a-z]+)?:\/\/[^\s"'<>]+/gi,
  /Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
];

export function sanitizeLogString(input: string): string {
  let sanitized = input;
  for (const pattern of INLINE_SECRET_PATTERNS) {
    sanitized = sanitized.replace(pattern, '[REDACTED]');
  }
  return sanitized;
}

class Logger {
  private logger: pino.Logger;

  constructor(loggerInstance?: pino.Logger) {
    if (loggerInstance) {
      this.logger = loggerInstance;
    } else {
      this.logger = pino({
        level: process.env.LOG_LEVEL || 'info',
        redact: {
          paths: LOG_REDACT_PATHS,
          censor: '[REDACTED]',
        },
        formatters: {
          level: (label) => {
            return { level: label.toUpperCase() };
          },
        },
        timestamp: pino.stdTimeFunctions.isoTime,
      });
    }
  }

  /**
   * Log info message
   */
  info(messageOrContext: string | LogContext, contextOrMessage?: LogContext | string): void {
    if (typeof messageOrContext === 'string') {
      // Called as info(message, context?)
      this.logger.info((contextOrMessage as LogContext) || {}, sanitizeLogString(messageOrContext));
    } else {
      // Called as info(context, message) - pino style
      this.logger.info(messageOrContext, sanitizeLogString((contextOrMessage as string) || ''));
    }
  }

  /**
   * Log warning message
   */
  warn(messageOrContext: string | LogContext, contextOrMessage?: LogContext | string): void {
    if (typeof messageOrContext === 'string') {
      this.logger.warn((contextOrMessage as LogContext) || {}, sanitizeLogString(messageOrContext));
    } else {
      this.logger.warn(messageOrContext, sanitizeLogString((contextOrMessage as string) || ''));
    }
  }

  /**
   * Log error message
   */
  error(errorOrMessage: Error | unknown | string, messageOrContext?: string | LogContext, context?: LogContext): void {
    if (typeof errorOrMessage === 'string') {
      // Called as error(message, context?)
      const errorContext = {
        ...((messageOrContext as LogContext) || {}),
        ...(context || {}),
      };
      this.logger.error(errorContext, sanitizeLogString(errorOrMessage));
    } else {
      // Called as error(error, message) or error(error, context)
      const message =
        typeof messageOrContext === 'string'
          ? messageOrContext
          : (context as unknown as string) || '';
      const errorContext = {
        ...(typeof messageOrContext === 'object' && messageOrContext !== null ? messageOrContext : {}),
        ...(context || {}),
        error:
          errorOrMessage instanceof Error
            ? {
                message: sanitizeLogString(errorOrMessage.message),
                stack: errorOrMessage.stack ? sanitizeLogString(errorOrMessage.stack) : undefined,
                name: errorOrMessage.name,
              }
            : errorOrMessage,
      };
      this.logger.error(errorContext, sanitizeLogString(message));
    }
  }

  /**
   * Log debug message
   */
  debug(messageOrContext: string | LogContext, contextOrMessage?: LogContext | string): void {
    if (typeof messageOrContext === 'string') {
      this.logger.debug((contextOrMessage as LogContext) || {}, sanitizeLogString(messageOrContext));
    } else {
      this.logger.debug(messageOrContext, sanitizeLogString((contextOrMessage as string) || ''));
    }
  }

  /**
   * Create child logger with context
   */
  child(context: LogContext): Logger {
    return new Logger(this.logger.child(context));
  }
}

export const logger = new Logger();
