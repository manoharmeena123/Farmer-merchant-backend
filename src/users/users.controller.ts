import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { UsersService } from './users.service';
import { AuditLogQueryDto, CreateUserDto, UpdateUserDto, UpdateUserPermissionsDto, UserQueryDto } from './dto/user.dto';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators/auth.decorators';

@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @RequirePermissions('users.read')
  findAll(@CurrentUser() user: AuthUser, @Query() query: UserQueryDto) {
    return this.usersService.findAll(user, query);
  }

  @Get('options')
  @RequirePermissions('users.read')
  options(@CurrentUser() user: AuthUser) {
    return this.usersService.options(user);
  }

  @Get('roles')
  @RequirePermissions('users.read')
  roles() {
    return this.usersService.listRoles();
  }

  @Get('permissions')
  @RequirePermissions('users.read')
  permissions() {
    return this.usersService.listPermissions();
  }

  @Get(':id')
  @RequirePermissions('users.read')
  findOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.usersService.findOne(user, id);
  }

  @Post()
  @RequirePermissions('users.write')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateUserDto) {
    return this.usersService.create(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('users.write')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateUserDto) {
    return this.usersService.update(user, id, dto);
  }

  @Patch(':id/permissions')
  @RequirePermissions('users.write')
  setPermissions(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateUserPermissionsDto,
  ) {
    return this.usersService.setPermissions(user, id, dto.overrides);
  }

  @Delete(':id')
  @RequirePermissions('users.write')
  deactivate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.usersService.deactivate(user, id);
  }
}

@Controller('audit-logs')
export class AuditLogsController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @RequirePermissions('audit.read')
  findAll(@CurrentUser() user: AuthUser, @Query() query: AuditLogQueryDto) {
    return this.usersService.auditLogs(user, query);
  }
}
