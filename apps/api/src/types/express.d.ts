import type { Role } from '@watchdog/shared';

export type CurrentUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  planId: string;
  timezone: string;
};

declare global {
  // Express's Request type is augmented through its global namespace.
  namespace Express {
    interface Request {
      /** Set by requireUser from the session. Read it only through currentUser(req). */
      user?: CurrentUser;
    }
  }
}
