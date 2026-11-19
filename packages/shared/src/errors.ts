/** Every error code the API can return, with its HTTP status (section 11.5). */
export const ERROR_STATUS = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  BAD_ORIGIN: 403,
  ACCOUNT_DISABLED: 403,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  PAYLOAD_TOO_LARGE: 413,
  QUOTA_EXCEEDED: 422,
  INTERVAL_TOO_SHORT: 422,
  TARGET_NOT_ALLOWED: 422,
  TARGET_RATE_LIMIT: 422,
  CHANNEL_NOT_VERIFIED: 422,
  CHANNEL_TYPE_NOT_IN_PLAN: 422,
  LINK_CODE_EXPIRED: 422,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

/** The body of every error response. */
export type ErrorBody = {
  error: {
    code: ErrorCode;
    message: string;
    fields: Record<string, string[]> | null;
    requestId: string;
  };
};

/** Thrown by API code; one middleware turns it into an ErrorBody (section 13.3). */
export class AppError extends Error {
  override name = 'AppError';
  readonly code: ErrorCode;
  readonly fields: Record<string, string[]> | null;

  constructor(code: ErrorCode, message: string, fields: Record<string, string[]> | null = null) {
    super(message);
    this.code = code;
    this.fields = fields;
  }
}
