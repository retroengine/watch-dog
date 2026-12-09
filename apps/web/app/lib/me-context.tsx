import type { MeDto } from '@watchdog/shared';
import { createContext, useContext } from 'react';

/** The signed-in user, provided by the app layout once /api/v1/me has loaded. */
export const MeContext = createContext<MeDto | null>(null);

export function useCurrentUser(): MeDto {
  const me = useContext(MeContext);
  if (!me) throw new Error('useCurrentUser must be used inside the app layout');
  return me;
}

/** The profile's time zone: every time on screen is shown in it. */
export const useTimeZone = () => useCurrentUser().timezone;
