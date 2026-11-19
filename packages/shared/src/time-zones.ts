/**
 * True for any IANA time zone the runtime knows, including aliases and UTC.
 * Not Intl.supportedValuesOf('timeZone'): on Node 24 that list omits 'UTC' and 'Asia/Kolkata'.
 */
export function isValidTimeZone(timeZone: string): boolean {
  if (timeZone.length === 0 || timeZone.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}
