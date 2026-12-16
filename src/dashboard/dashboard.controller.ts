import { Controller, Get, Query } from '@nestjs/common';
import { DashboardService } from './dashboard.service';
import { AuthUser, CurrentUser } from '../common/decorators/auth.decorators';

@Controller()
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get('dashboard/stats')
  stats(@CurrentUser() user: AuthUser) {
    return this.dashboardService.stats(user);
  }

  @Get('search')
  search(@CurrentUser() user: AuthUser, @Query('q') q?: string) {
    return this.dashboardService.globalSearch(user, q || '');
  }
}
