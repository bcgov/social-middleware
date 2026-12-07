import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Request } from 'express';
import { CydbSessionPayload } from './interfaces/cydb-session-payload.interface';
import { CydbAuthService } from './cydb-auth.service';

export interface CydbAuthenticatedRequest extends Request {
  cydbUser?: CydbSessionPayload;
}

/** Guard for portal endpoints. Only accepts the cydb_session cookie. */
@Injectable()
export class CydbSessionGuard implements CanActivate {
  constructor(private readonly cydbAuthService: CydbAuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<CydbAuthenticatedRequest>();

    const payload = await this.cydbAuthService.verifySession(request);
    if (!payload) return false;

    request.cydbUser = payload;
    return true;
  }
}
