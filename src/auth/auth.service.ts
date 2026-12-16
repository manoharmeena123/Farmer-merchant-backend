import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { compare, hash } from 'bcryptjs';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { permissionsForRole } from '../common/permissions';
import { ChangePasswordDto, ForgotPasswordDto, LoginDto, RegisterMerchantDto, ResetPasswordDto, UpdateProfileDto } from './dto/auth.dto';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  private async effectivePermissions(user: any): Promise<string[]> {
    if (user.role.name === 'SUPER_ADMIN') return permissionsForRole('SUPER_ADMIN');
    const set = new Set<string>((user.role.rolePermissions || []).map((rp: any) => rp.permission.code));
    for (const up of user.permissions || []) {
      if (up.granted) set.add(up.permission.code);
      else set.delete(up.permission.code);
    }
    return Array.from(set);
  }

  private async serializeUser(user: any) {
    const permissions = await this.effectivePermissions(user);
    const business = user.business
      ? {
          id: user.business.id,
          name: user.business.name,
          merchantName: user.business.merchantName,
          mandiName: user.business.mandiName,
          logoUrl: user.business.logoUrl,
          address: user.business.address,
          mobile: user.business.mobile,
          gstNumber: user.business.gstNumber,
          financialYear: user.business.financialYear,
          currency: user.business.currency,
          defaultLanguage: user.business.defaultLanguage,
          defaultWeightUnit: user.business.defaultWeightUnit,
          invoicePrefix: user.business.invoicePrefix,
          receiptPrefix: user.business.receiptPrefix,
        }
      : null;
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      phone: user.phone,
      role: user.role.name,
      roleLabel: user.role.label,
      status: user.status,
      avatarUrl: user.avatarUrl,
      businessId: user.businessId,
      business,
      permissions,
      lastLoginAt: user.lastLoginAt,
      createdAt: user.createdAt,
    };
  }

  async registerMerchant(dto: RegisterMerchantDto) {
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) throw new BadRequestException('An account with this email already exists');

    const merchantRole = await this.prisma.role.findUnique({ where: { name: 'MERCHANT' } });
    if (!merchantRole) throw new BadRequestException('Roles are not seeded. Please run the seed script first.');

    const passwordHash = await hash(dto.password, 10);
    const businessName = dto.businessName.trim();
    const ownerName = dto.ownerName.trim();
    const phone = dto.phone?.trim() || null;

    await this.prisma.$transaction(async (tx) => {
      const business = await tx.business.create({
        data: {
          name: businessName,
          merchantName: ownerName,
          mandiName: dto.mandiName?.trim() || null,
          mobile: phone,
          defaultLanguage: dto.defaultLanguage?.trim() || 'en',
          settings: {
            create: {
              notificationPreferences: { paymentPending: true, paymentOverdue: true, lowStock: true, purchase: true, sale: true, dailyReport: false },
              printSettings: { paperSize: 'A4', showLogo: true, showGst: true, showFooter: true, copies: 1 },
              footerNote: 'Thank you for your business.',
              lowStockAlerts: true,
              paymentReminderDays: 7,
            },
          },
        },
      });
      const owner = await tx.user.create({
        data: {
          businessId: business.id,
          email,
          passwordHash,
          name: ownerName,
          phone,
          roleId: merchantRole.id,
        },
      });
      await tx.auditLog.create({
        data: {
          businessId: business.id,
          userId: owner.id,
          action: 'CREATE',
          entity: 'Business',
          entityId: business.id,
          description: `Registered business ${business.name} with owner ${ownerName} (${email})`,
          newValues: { name: business.name, merchantName: business.merchantName, ownerEmail: email },
        },
      });
    });

    return this.login({ email, password: dto.password });
  }

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email.trim().toLowerCase() },
      include: {
        role: { include: { rolePermissions: { include: { permission: true } } } },
        permissions: { include: { permission: true } },
        business: true,
      },
    });
    if (!user) throw new UnauthorizedException('Invalid email or password');
    if (user.status !== 'ACTIVE') throw new UnauthorizedException('Your account has been deactivated. Contact the merchant admin.');

    const ok = await compare(dto.password, user.passwordHash);
    if (!ok) throw new UnauthorizedException('Invalid email or password');

    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
      include: {
        role: { include: { rolePermissions: { include: { permission: true } } } },
        permissions: { include: { permission: true } },
        business: true,
      },
    });

    const accessToken = await this.jwt.signAsync({
      sub: user.id,
      email: user.email,
      role: user.role.name,
      businessId: user.businessId,
    });

    return { accessToken, user: await this.serializeUser(updated) };
  }

  async me(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        role: { include: { rolePermissions: { include: { permission: true } } } },
        permissions: { include: { permission: true } },
        business: true,
      },
    });
    if (!user) throw new UnauthorizedException('User not found');
    return this.serializeUser(user);
  }

  async forgotPassword(dto: ForgotPasswordDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email.trim().toLowerCase() } });
    const generic = { message: 'If an account exists with this email, a password reset link has been generated.' };
    if (!user) return generic;

    const rawToken = crypto.randomBytes(24).toString('hex');
    const hashed = crypto.createHash('sha256').update(rawToken).digest('hex');
    await this.prisma.user.update({
      where: { id: user.id },
      data: { resetToken: hashed, resetTokenExpiry: new Date(Date.now() + 60 * 60 * 1000) },
    });

    // In production an email/SMS gateway would deliver this token. For local development it is returned.
    if ((this.config.get<string>('NODE_ENV') || 'development') !== 'production') {
      return { ...generic, resetToken: rawToken };
    }
    return generic;
  }

  async resetPassword(dto: ResetPasswordDto) {
    const hashed = crypto.createHash('sha256').update(dto.token).digest('hex');
    const user = await this.prisma.user.findFirst({
      where: { resetToken: hashed, resetTokenExpiry: { gt: new Date() } },
    });
    if (!user) throw new BadRequestException('Reset token is invalid or has expired');

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await hash(dto.password, 10),
        resetToken: null,
        resetTokenExpiry: null,
      },
    });
    return { message: 'Password reset successfully. You can now log in.' };
  }

  async changePassword(userId: string, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException();
    const ok = await compare(dto.currentPassword, user.passwordHash);
    if (!ok) throw new BadRequestException('Current password is incorrect');
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await hash(dto.newPassword, 10) },
    });
    return { message: 'Password changed successfully' };
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { name: dto.name, phone: dto.phone, avatarUrl: dto.avatarUrl },
    });
    return this.me(userId);
  }
}
