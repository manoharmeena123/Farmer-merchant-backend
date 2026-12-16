import { Body, Controller, Get, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { Response } from 'express';
import { ReportsService } from './reports.service';
import { CreateExpenseDto, CustomReportQueryDto } from './dto/report.dto';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators/auth.decorators';

@Controller('reports')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Get('overview')
  @RequirePermissions('reports.read')
  overview(@CurrentUser() user: AuthUser, @Query('from') from?: string, @Query('to') to?: string) {
    return this.reportsService.overview(user, { from, to });
  }

  @Get('daily')
  @RequirePermissions('reports.read')
  daily(@CurrentUser() user: AuthUser, @Query('date') date?: string) {
    return this.reportsService.daily(user, { date });
  }

  @Get('monthly')
  @RequirePermissions('reports.read')
  monthly(@CurrentUser() user: AuthUser, @Query('month') month?: string) {
    return this.reportsService.monthly(user, { month });
  }

  @Get('custom')
  @RequirePermissions('reports.read')
  custom(@CurrentUser() user: AuthUser, @Query() query: CustomReportQueryDto) {
    return this.reportsService.custom(user, query);
  }

  @Get('expenses')
  @RequirePermissions('reports.read')
  listExpenses(@CurrentUser() user: AuthUser, @Query('from') from?: string, @Query('to') to?: string) {
    return this.reportsService.listExpenses(user, { from, to });
  }

  @Post('expenses')
  @RequirePermissions('payments.write')
  createExpense(@CurrentUser() user: AuthUser, @Body() dto: CreateExpenseDto) {
    return this.reportsService.createExpense(user, dto);
  }

  @Get('export')
  @RequirePermissions('reports.read')
  async exportReport(
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) res: Response,
    @Query() query: Record<string, string>,
  ) {
    const result = await this.reportsService.exportReport(user, query as any);
    res.setHeader('Content-Type', result.mime);
    res.setHeader('Content-Disposition', `attachment; filename="${result.fileName}"`);
    res.setHeader('Content-Length', String(result.buffer.length));
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    return new StreamableFile(result.buffer);
  }
}
