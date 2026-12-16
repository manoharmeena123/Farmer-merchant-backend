import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { CommissionsService } from './commissions.service';
import {
  CommissionQueryDto, CreateCommissionRuleDto, ResolveCommissionDto, UpdateCommissionRuleDto,
} from './dto/commission.dto';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators/auth.decorators';

@Controller('commissions')
export class CommissionsController {
  constructor(private readonly commissionsService: CommissionsService) {}

  @Get()
  @RequirePermissions('commissions.read')
  findAll(@CurrentUser() user: AuthUser, @Query() query: CommissionQueryDto) {
    return this.commissionsService.findAll(user, query);
  }

  @Post('resolve')
  @RequirePermissions('commissions.read')
  resolve(@CurrentUser() user: AuthUser, @Body() dto: ResolveCommissionDto) {
    return this.commissionsService.resolve(user, dto);
  }

  @Post()
  @RequirePermissions('commissions.write')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateCommissionRuleDto) {
    return this.commissionsService.create(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('commissions.write')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateCommissionRuleDto) {
    return this.commissionsService.update(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('commissions.write')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.commissionsService.remove(user, id);
  }
}
