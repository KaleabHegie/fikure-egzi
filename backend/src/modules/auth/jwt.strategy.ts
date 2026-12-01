import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import type { AuthenticatedUser, JwtPayload } from '../../common/types/authenticated-user.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { toAuthenticatedUser, USER_WITH_ACCESS } from './user-principal.js';

/**
 * Validates the bearer token, then reloads the user's roles and permissions
 * from the database on every request — so deactivating a user, revoking a
 * permission or signing a device out takes effect immediately, not when the
 * token expires.
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: AppConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.auth.accessSecret,
      algorithms: ['HS256'],
    });
  }

  async validate(payload: JwtPayload): Promise<AuthenticatedUser> {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: USER_WITH_ACCESS,
    });
    if (!user || !user.isActive) {
      throw new UnauthorizedException('Account is inactive or no longer exists');
    }
    // A device signed out from another one stops at once, not when its token expires.
    if (payload.sid) {
      const alive = await this.prisma.refreshToken.count({
        where: { sessionId: payload.sid, userId: user.id, revokedAt: null },
      });
      if (alive === 0) throw new UnauthorizedException('Session expired. Please sign in again.');
    }
    return { ...toAuthenticatedUser(user), ...(payload.sid && { sessionId: payload.sid }) };
  }
}
