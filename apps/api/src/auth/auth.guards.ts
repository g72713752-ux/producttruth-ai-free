import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AuthUserContext } from '../common/data-store.types';
import { SESSION_COOKIE, parseCookies } from './auth-cookies';
import { AuthService } from './auth.service';

export interface AuthenticatedRequest extends Request {
  user?: AuthUserContext;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUserContext => {
    const request = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!request.user) {
      throw new UnauthorizedException({
        errorCode: 'AUTH_REQUIRED',
        message: 'Authentication required.',
      });
    }
    return request.user;
  },
);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly authService: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const cookieToken = parseCookies(request.headers.cookie)[SESSION_COOKIE]?.trim();
    const authHeader = request.headers.authorization;
    const bearerToken =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : '';
    const token = cookieToken || bearerToken;
    if (!token) {
      throw new UnauthorizedException({
        errorCode: 'AUTH_MISSING_SESSION',
        message: 'Authentication requires a session cookie or bearer token.',
      });
    }

    request.user = await this.authService.verifyAccessToken(token);
    return true;
  }
}

@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!request.user) {
      throw new UnauthorizedException({
        errorCode: 'AUTH_REQUIRED',
        message: 'Authentication required.',
      });
    }
    if (request.user.role !== 'admin') {
      throw new ForbiddenException({
        errorCode: 'FORBIDDEN_ADMIN_ONLY',
        message: 'Administrator privileges are required for this endpoint.',
      });
    }
    return true;
  }
}
