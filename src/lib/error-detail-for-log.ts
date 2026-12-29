/**
 * Error text for logs only. Never place the result in a response body. An error that may quote a person or a
 * provider (every email send) is logged with `errorCode` (`log-error-code.ts`) instead.
 */
export function errorDetailForLog(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}
