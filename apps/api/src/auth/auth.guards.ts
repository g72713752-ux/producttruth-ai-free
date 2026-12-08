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
    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException({
        errorCode: 'AUTH_MISSING_BEARER',
        message: 'Bearer authentication token is required.',
      });
    }

    const token = authHeader.slice('Bearer '.length).trim();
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
