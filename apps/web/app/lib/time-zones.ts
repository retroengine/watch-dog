/** Every IANA zone the browser knows, plus UTC, India and the current value, sorted for a <select>. */
export function zoneList(current: string): string[] {
  const zones = new Set(typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []);
  for (const z of ['UTC', 'Asia/Kolkata', current]) zones.add(z);
  return [...zones].sort();
}
