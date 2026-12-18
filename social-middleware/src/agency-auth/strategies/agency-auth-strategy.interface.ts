import { Request, Response } from 'express';

export const AGENCY_AUTH_STRATEGY = 'AGENCY_AUTH_STRATEGY';

export interface AgencyAuthStrategy {
  /** GET /auth/agency/login */
  handleLogin(req: Request, res: Response): Promise<void>;
  /** GET /auth/agency/callback */
  handleCallback(req: Request, res: Response): Promise<void>;
  /** GET /auth/agency/logout */
  handleLogout(req: Request, res: Response): Promise<void>;
}
