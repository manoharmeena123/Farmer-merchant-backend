import { Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators/auth.decorators';

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get()
  @RequirePermissions('notifications.read')
  list(
    @CurrentUser() user: AuthUser,
    @Query('unreadOnly') unreadOnly?: string,
    @Query('type') type?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.notificationsService.list(user, { unreadOnly, type, page, limit });
  }

  @Get('unread-count')
  @RequirePermissions('notifications.read')
  unreadCount(@CurrentUser() user: AuthUser) {
    return this.notificationsService.unreadCount(user);
  }

  @Post('read-all')
  @HttpCode(200)
  @RequirePermissions('notifications.write')
  markAllRead(@CurrentUser() user: AuthUser) {
    return this.notificationsService.markAllRead(user);
  }

  @Post('refresh')
  @HttpCode(200)
  @RequirePermissions('notifications.write')
  refresh(@CurrentUser() user: AuthUser) {
    return this.notificationsService.refresh(user);
  }

  @Post(':id/read')
  @HttpCode(200)
  @RequirePermissions('notifications.write')
  markRead(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.notificationsService.markRead(user, id);
  }

  @Post(':id/unread')
  @HttpCode(200)
  @RequirePermissions('notifications.write')
  markUnread(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.notificationsService.markUnread(user, id);
  }

  @Delete(':id')
  @RequirePermissions('notifications.write')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.notificationsService.remove(user, id);
  }
}
