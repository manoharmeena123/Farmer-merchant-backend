import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, RoleName, Status } from '@prisma/client';
import { hash } from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../common/services/audit.service';
import { PERMISSIONS, permissionsForRole } from '../common/permissions';
import { AuthUser } from '../common/decorators/auth.decorators';
import { endOfDay, parseDateInput, startOfDay, toDateOnly } from '../common/utils/dates';
import { AuditLogQueryDto, CreateUserDto, PermissionOverrideDto, UpdateUserDto, UserQueryDto } from './dto/user.dto';

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private serialize(user: any) {
    const granted: string[] = [];
    if (user.role.name === 'SUPER_ADMIN') {
      granted.push(...permissionsForRole('SUPER_ADMIN'));
    } else {
      const set = new Set<string>();
      for (const rp of user.role.rolePermissions || []) set.add(rp.permission.code);
      for (const up of user.permissions || []) {
        if (up.granted) set.add(up.permission.code);
        else set.delete(up.permission.code);
      }
      granted.push(...Array.from(set));
    }
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role.name,
      roleLabel: user.role.label,
      status: user.status,
      avatarUrl: user.avatarUrl,
      lastLoginAt: user.lastLoginAt,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      permissions: granted,
      overrides: (user.permissions || []).map((up: any) => ({ code: up.permission.code, granted: up.granted })),
    };
  }

  private readonly userInclude = {
    role: { include: { rolePermissions: { include: { permission: true } } } },
    permissions: { include: { permission: true } },
  } as const;

  private async applyOverrides(tx: Prisma.TransactionClient, userId: string, overrides?: PermissionOverrideDto[]) {
    if (!overrides) return;
    const codes = overrides.map((o) => o.code);
    const permissions = await this.prisma.permission.findMany({ where: { code: { in: codes } } });
    const map = new Map(permissions.map((p) => [p.code, p.id]));
    const invalid = codes.filter((c) => !map.has(c));
    if (invalid.length) throw new BadRequestException(`Unknown permission code(s): ${invalid.join(', ')}`);

    await tx.userPermission.deleteMany({ where: { userId } });
    if (overrides.length) {
      await tx.userPermission.createMany({
        data: overrides.map((o) => ({ userId, permissionId: map.get(o.code)!, granted: o.granted })),
        skipDuplicates: true,
      });
    }
  }

  async findAll(user: AuthUser, query: UserQueryDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const search = query.search?.trim();
    const where: Prisma.UserWhereInput = {
      businessId: user.businessId,
      ...(query.role ? { role: { name: query.role } } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { email: { contains: search, mode: 'insensitive' } },
              { phone: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [total, users] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        include: this.userInclude,
        orderBy: [{ createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    const roleGroups = await this.prisma.user.groupBy({
      by: ['roleId'],
      where: { businessId: user.businessId },
      _count: { _all: true },
    });
    const roles = await this.prisma.role.findMany();
    const roleMap = new Map(roles.map((r) => [r.id, r.name]));
    const summary: Record<string, number> = { total: 0, active: 0 };
    for (const r of roles) summary[r.name] = 0;
    for (const g of roleGroups) {
      const name = roleMap.get(g.roleId);
      if (name) summary[name] = g._count._all;
    }
    const activeCount = await this.prisma.user.count({ where: { businessId: user.businessId, status: 'ACTIVE' } });
    summary.active = activeCount;

    return {
      data: users.map((u) => this.serialize(u)),
      summary,
      meta: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  async options(user: AuthUser) {
    const users = await this.prisma.user.findMany({
      where: { businessId: user.businessId, status: 'ACTIVE' },
      select: { id: true, name: true, email: true, role: { select: { name: true, label: true } } },
      orderBy: { name: 'asc' },
    });
    return { data: users.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role.name, roleLabel: u.role.label })) };
  }

  async findOne(user: AuthUser, id: string) {
    const found = await this.prisma.user.findFirst({
      where: { id, businessId: user.businessId },
      include: this.userInclude,
    });
    if (!found) throw new NotFoundException('Employee not found');
    return this.serialize(found);
  }

  async create(user: AuthUser, dto: CreateUserDto) {
    if (dto.role === RoleName.SUPER_ADMIN) {
      throw new ForbiddenException('Super Admin accounts can only be created from business management');
    }
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) throw new BadRequestException('A user with this email already exists');

    const role = await this.prisma.role.findUnique({ where: { name: dto.role } });
    if (!role) throw new BadRequestException('Selected role does not exist. Run database seeding.');

    const passwordHash = await hash(dto.password, 10);
    const created = await this.prisma.$transaction(async (tx) => {
      const newUser = await tx.user.create({
        data: {
          businessId: user.businessId,
          email,
          passwordHash,
          name: dto.name.trim(),
          phone: dto.phone?.trim() || null,
          roleId: role.id,
          status: dto.status || Status.ACTIVE,
        },
      });
      await this.applyOverrides(tx, newUser.id, dto.permissionOverrides);
      return tx.user.findUniqueOrThrow({ where: { id: newUser.id }, include: this.userInclude });
    });

    await this.audit.log({
      businessId: user.businessId,
      userId: user.id,
      action: 'CREATE',
      entity: 'User',
      entityId: created.id,
      description: `Created employee ${created.name} (${created.email}) with role ${role.label}`,
      newValues: { name: created.name, email: created.email, role: role.name, status: created.status },
    });

    return this.serialize(created);
  }

  async update(user: AuthUser, id: string, dto: UpdateUserDto) {
    const target = await this.prisma.user.findFirst({
      where: { id, businessId: user.businessId },
      include: { role: true },
    });
    if (!target) throw new NotFoundException('Employee not found');
    if (target.role.name === 'SUPER_ADMIN') {
      throw new ForbiddenException('Super Admin accounts cannot be modified from employee management');
    }
    if (dto.role === RoleName.SUPER_ADMIN) {
      throw new ForbiddenException('Cannot assign Super Admin role');
    }

    const data: Prisma.UserUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.phone !== undefined) data.phone = dto.phone?.trim() || null;
    if (dto.status !== undefined) {
      this.assertStatusChangeAllowed(user, target, dto.status);
      data.status = dto.status;
    }
    if (dto.password) data.passwordHash = await hash(dto.password, 10);
    if (dto.role && dto.role !== target.role.name) {
      Object.assign(data, await this.buildRoleConnect(user, target, dto.role));
    }

    await this.assertMerchantRemains(user.businessId, target, dto.status);

    const updated = await this.prisma.$transaction(async (tx) => {
      if (Object.keys(data).length) await tx.user.update({ where: { id: target.id }, data });
      if (dto.permissionOverrides !== undefined) {
        await this.applyOverrides(tx, target.id, dto.permissionOverrides);
      }
      return tx.user.findUniqueOrThrow({ where: { id: target.id }, include: this.userInclude });
    });

    await this.audit.log({
      businessId: user.businessId,
      userId: user.id,
      action: 'UPDATE',
      entity: 'User',
      entityId: target.id,
      description: `Updated employee ${updated.name} (${updated.email})`,
      oldValues: { name: target.name, phone: target.phone, role: target.role.name, status: target.status },
      newValues: {
        name: updated.name,
        phone: updated.phone,
        role: updated.role.name,
        status: updated.status,
        passwordChanged: Boolean(dto.password),
        overridesChanged: dto.permissionOverrides !== undefined,
      },
    });

    return this.serialize(updated);
  }

  /** Editing one's own account must not deactivate it. */
  private assertStatusChangeAllowed(user: AuthUser, target: { id: string }, status: Status) {
    if (target.id === user.id && status === Status.INACTIVE) {
      throw new BadRequestException('You cannot deactivate your own account');
    }
  }

  /** Resolves a role change into Prisma connect data; users cannot change their own role. */
  private async buildRoleConnect(user: AuthUser, target: { id: string }, roleName: RoleName) {
    if (target.id === user.id) throw new BadRequestException('You cannot change your own role');
    const role = await this.prisma.role.findUnique({ where: { name: roleName } });
    if (!role) throw new BadRequestException('Selected role does not exist');
    return { role: { connect: { id: role.id } } };
  }

  /** Deactivating a merchant owner must leave at least one active merchant behind. */
  private async assertMerchantRemains(businessId: string, target: { role: { name: string }; status: Status }, status?: Status) {
    if (status !== Status.INACTIVE || target.role.name !== 'MERCHANT' || target.status !== Status.ACTIVE) return;
    const activeMerchants = await this.prisma.user.count({
      where: { businessId, status: 'ACTIVE', role: { name: 'MERCHANT' } },
    });
    if (activeMerchants <= 1) throw new BadRequestException('At least one active merchant owner is required');
  }

  async setPermissions(user: AuthUser, id: string, overrides: PermissionOverrideDto[]) {
    return this.update(user, id, { permissionOverrides: overrides });
  }

  async deactivate(user: AuthUser, id: string) {
    const target = await this.prisma.user.findFirst({
      where: { id, businessId: user.businessId },
      include: { role: true },
    });
    if (!target) throw new NotFoundException('Employee not found');
    if (target.id === user.id) throw new BadRequestException('You cannot deactivate your own account');
    if (target.role.name === 'SUPER_ADMIN') throw new ForbiddenException('Super Admin accounts cannot be deactivated');
    if (target.role.name === 'MERCHANT') {
      const activeMerchants = await this.prisma.user.count({
        where: { businessId: user.businessId, status: 'ACTIVE', role: { name: 'MERCHANT' } },
      });
      if (activeMerchants <= 1) throw new BadRequestException('At least one active merchant owner is required');
    }
    const updated = await this.prisma.user.update({
      where: { id: target.id },
      data: { status: Status.INACTIVE },
      include: this.userInclude,
    });
    await this.audit.log({
      businessId: user.businessId,
      userId: user.id,
      action: 'DEACTIVATE',
      entity: 'User',
      entityId: target.id,
      description: `Deactivated employee ${target.name} (${target.email})`,
    });
    return this.serialize(updated);
  }

  async listRoles() {
    const roles = await this.prisma.role.findMany({
      include: { rolePermissions: { include: { permission: true } } },
      orderBy: { name: 'asc' },
    });
    return {
      data: roles.map((r) => ({
        id: r.id,
        name: r.name,
        label: r.label,
        description: r.description,
        assignable: r.name !== 'SUPER_ADMIN',
        permissions: r.name === 'SUPER_ADMIN'
          ? permissionsForRole('SUPER_ADMIN')
          : r.rolePermissions.map((rp) => rp.permission.code),
      })),
    };
  }

  async listPermissions() {
    const modules: Record<string, typeof PERMISSIONS> = {};
    for (const p of PERMISSIONS) {
      if (!modules[p.module]) modules[p.module] = [];
      modules[p.module].push(p);
    }
    return {
      data: PERMISSIONS,
      modules: Object.entries(modules).map(([module, permissions]) => ({ module, permissions })),
    };
  }

  async auditLogs(user: AuthUser, query: AuditLogQueryDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const search = query.search?.trim();
    const where: Prisma.AuditLogWhereInput = {
      businessId: user.businessId,
      ...(query.entity ? { entity: query.entity } : {}),
      ...(query.action ? { action: query.action } : {}),
      ...(query.userId ? { userId: query.userId } : {}),
      ...(search
        ? {
            OR: [
              { description: { contains: search, mode: 'insensitive' } },
              { entity: { contains: search, mode: 'insensitive' } },
              { action: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    if (query.from || query.to) {
      const fromDate = query.from ? parseDateInput(query.from) : null;
      const toDate = query.to ? parseDateInput(query.to) : null;
      where.createdAt = {
        ...(fromDate ? { gte: startOfDay(toDateOnly(fromDate)) } : {}),
        ...(toDate ? { lte: endOfDay(toDateOnly(toDate)) } : {}),
      };
    }

    const [total, logs, entityGroups, actionGroups] = await Promise.all([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        include: { user: { select: { id: true, name: true, email: true, role: { select: { name: true, label: true } } } } },
        orderBy: [{ createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.auditLog.groupBy({ by: ['entity'], where: { businessId: user.businessId }, _count: { _all: true } }),
      this.prisma.auditLog.groupBy({ by: ['action'], where: { businessId: user.businessId }, _count: { _all: true } }),
    ]);

    return {
      data: logs.map((l) => ({
        ...l,
        user: l.user
          ? { id: l.user.id, name: l.user.name, email: l.user.email, role: l.user.role.name, roleLabel: l.user.role.label }
          : null,
      })),
      filters: {
        entities: entityGroups.map((g) => g.entity).sort((a, b) => a.localeCompare(b)),
        actions: actionGroups.map((g) => g.action).sort((a, b) => a.localeCompare(b)),
      },
      meta: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }
}
