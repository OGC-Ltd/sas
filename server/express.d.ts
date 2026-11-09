// What the session check puts on every /api/p request. Types only.
import type { Role } from '../shared/api.ts';

declare global {
  namespace Express {
    interface Request {
      projectId: number;
      role: Role;
      // The client's link; null on the team's side.
      linkId: number | null;
      sessionId: number;
      // Who a team change is recorded against: the member's email, or "backup code". Null for clients.
      actor: string | null;
    }
  }
}

export {};
