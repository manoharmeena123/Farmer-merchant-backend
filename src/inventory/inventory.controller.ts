import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { InventoryMovementType } from '@prisma/client';
import { InventoryService } from './inventory.service';
import { AdjustStockDto } from '../products/dto/product.dto';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators/auth.decorators';

@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Get()
  @RequirePermissions('inventory.read')
  findAll(
    @CurrentUser() user: AuthUser,
    @Query('search') search?: string,
    @Query('lowStockOnly') lowStockOnly?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('sortBy') sortBy?: string,
    @Query('sortOrder') sortOrder?: string,
  ) {
    return this.inventoryService.findAll(user, { search, lowStockOnly, page, limit, sortBy, sortOrder });
  }

  @Get('movements')
  @RequirePermissions('inventory.read')
  movements(
    @CurrentUser() user: AuthUser,
    @Query('productId') productId?: string,
    @Query('type') type?: InventoryMovementType,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    return this.inventoryService.movements(user, { productId, type, from, to, page, limit });
  }

  @Get('register')
  @RequirePermissions('inventory.read')
  register(@CurrentUser() user: AuthUser, @Query('from') from?: string, @Query('to') to?: string) {
    return this.inventoryService.register(user, { from, to });
  }

  @Post('adjust')
  @RequirePermissions('inventory.write')
  adjust(@CurrentUser() user: AuthUser, @Body() dto: AdjustStockDto) {
    return this.inventoryService.adjust(user, dto);
  }
}
