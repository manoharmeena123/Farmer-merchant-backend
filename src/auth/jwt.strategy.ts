import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../prisma/prisma.service';
import { permissionsForRole } from '../common/permissions';

export interface JwtPayload {
  sub: string;
  email: string;
  role: string;
  businessId: string | null;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.get<string>('JWT_SECRET') || 'dev-secret',
    });
  }

  async validate(payload: JwtPayload) {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: {
        role: { include: { rolePermissions: { include: { permission: true } } } },
        permissions: { include: { permission: true } },
      },
    });
    if (!user || user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is inactive or no longer exists');
    }

    let permissions: string[];
    if (user.role.name === 'SUPER_ADMIN') {
      permissions = permissionsForRole('SUPER_ADMIN');
    } else {
      const set = new Set<string>((user.role as any).rolePermissions.map((rp: any) => rp.permission.code));
      for (const up of user.permissions) {
        if (up.granted) set.add(up.permission.code);
        else set.delete(up.permission.code);
      }
      permissions = Array.from(set);
    }

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role.name,
      businessId: user.businessId || payload.businessId || '',
      permissions,
    };
  }
}
