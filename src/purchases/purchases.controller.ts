import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { PurchasesService } from './purchases.service';
import { CancelTransactionDto, CreatePurchaseDto, PurchaseQueryDto, UpdatePurchaseDto } from './dto/purchase.dto';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators/auth.decorators';

@Controller('purchases')
export class PurchasesController {
  constructor(private readonly purchasesService: PurchasesService) {}

  @Get()
  @RequirePermissions('purchases.read')
  findAll(@CurrentUser() user: AuthUser, @Query() query: PurchaseQueryDto) {
    return this.purchasesService.findAll(user, query);
  }

  @Get(':id')
  @RequirePermissions('purchases.read')
  findOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.purchasesService.findOne(user, id);
  }

  @Post()
  @RequirePermissions('purchases.write')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePurchaseDto) {
    return this.purchasesService.create(user, dto);
  }

  @Post(':id/confirm')
  @RequirePermissions('purchases.write')
  confirmDraft(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.purchasesService.confirmDraft(user, id);
  }

  @Patch(':id')
  @RequirePermissions('purchases.write')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdatePurchaseDto) {
    return this.purchasesService.update(user, id, dto);
  }

  @Post(':id/cancel')
  @RequirePermissions('purchases.write')
  cancel(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: CancelTransactionDto) {
    return this.purchasesService.cancel(user, id, dto);
  }
}
