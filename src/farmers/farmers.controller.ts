import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { FarmersService } from './farmers.service';
import { CreateFarmerDto, FarmerQueryDto, UpdateFarmerDto } from './dto/farmer.dto';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators/auth.decorators';

@Controller('farmers')
export class FarmersController {
  constructor(private readonly farmersService: FarmersService) {}

  @Get()
  @RequirePermissions('farmers.read')
  findAll(@CurrentUser() user: AuthUser, @Query() query: FarmerQueryDto) {
    return this.farmersService.findAll(user, query);
  }

  @Get('options')
  @RequirePermissions('farmers.read')
  options(@CurrentUser() user: AuthUser, @Query('search') search?: string) {
    return this.farmersService.options(user, search);
  }

  @Get(':id')
  @RequirePermissions('farmers.read')
  findOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.farmersService.findOne(user, id);
  }

  @Get(':id/ledger')
  @RequirePermissions('farmers.read')
  getLedger(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.farmersService.getLedger(user, id, from, to);
  }

  @Get(':id/payments')
  @RequirePermissions('farmers.read')
  getPayments(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.farmersService.getPayments(user, id);
  }

  @Post()
  @RequirePermissions('farmers.write')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateFarmerDto) {
    return this.farmersService.create(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('farmers.write')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateFarmerDto) {
    return this.farmersService.update(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('farmers.write')
  deactivate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.farmersService.deactivate(user, id);
  }
}
