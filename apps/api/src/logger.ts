import pino, { stdSerializers, type DestinationStream, type Logger } from 'pino';

export type { Logger };

/** JSON logs that never contain credentials or one-time tokens (section 13.6). */
export function createLogger(level: string, destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      // pg errors carry `detail` ("Failing row contains (...)"), which can quote user data.
      serializers: {
        err: (err: Error) => {
          const out: Record<string, unknown> = { ...stdSerializers.err(err) };
          delete out.detail;
          return out;
        },
      },
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          // After the reset link, the app page's URL holds the token, and its requests send it as Referer.
          'req.headers.referer',
          'res.headers["set-cookie"]',
          // Auth redirects carry one-time tokens (the reset link redirects to `...?token=`).
          'res.headers.location',
        ],
        censor: '[redacted]',
      },
    },
    destination,
  );
}
