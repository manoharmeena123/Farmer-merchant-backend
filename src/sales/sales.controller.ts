import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { SalesService } from './sales.service';
import { CreateSaleDto, SaleQueryDto, UpdateSaleDto } from './dto/sale.dto';
import { CancelTransactionDto } from '../purchases/dto/purchase.dto';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators/auth.decorators';

@Controller('sales')
export class SalesController {
  constructor(private readonly salesService: SalesService) {}

  @Get()
  @RequirePermissions('sales.read')
  findAll(@CurrentUser() user: AuthUser, @Query() query: SaleQueryDto) {
    return this.salesService.findAll(user, query);
  }

  @Get(':id')
  @RequirePermissions('sales.read')
  findOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.salesService.findOne(user, id);
  }

  @Post()
  @RequirePermissions('sales.write')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateSaleDto) {
    return this.salesService.create(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('sales.write')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateSaleDto) {
    return this.salesService.update(user, id, dto);
  }

  @Post(':id/cancel')
  @RequirePermissions('sales.write')
  cancel(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: CancelTransactionDto) {
    return this.salesService.cancel(user, id, dto);
  }
}
