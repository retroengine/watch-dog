import pino, { type DestinationStream, type Logger } from 'pino';

export type { Logger };

/** JSON logs that never contain credentials (section 13.6). */
export function createLogger(level: string, destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      redact: {
        paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
        censor: '[redacted]',
      },
    },
    destination,
  );
}
