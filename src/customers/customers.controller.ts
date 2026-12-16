import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { CustomersService } from './customers.service';
import { CreateCustomerDto, CustomerQueryDto, UpdateCustomerDto } from './dto/customer.dto';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators/auth.decorators';

@Controller('customers')
export class CustomersController {
  constructor(private readonly customersService: CustomersService) {}

  @Get()
  @RequirePermissions('customers.read')
  findAll(@CurrentUser() user: AuthUser, @Query() query: CustomerQueryDto) {
    return this.customersService.findAll(user, query);
  }

  @Get('options')
  @RequirePermissions('customers.read')
  options(@CurrentUser() user: AuthUser, @Query('search') search?: string) {
    return this.customersService.options(user, search);
  }

  @Get(':id')
  @RequirePermissions('customers.read')
  findOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.customersService.findOne(user, id);
  }

  @Get(':id/ledger')
  @RequirePermissions('customers.read')
  getLedger(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.customersService.getLedger(user, id, from, to);
  }

  @Get(':id/payments')
  @RequirePermissions('customers.read')
  getPayments(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.customersService.getPayments(user, id);
  }

  @Post()
  @RequirePermissions('customers.write')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateCustomerDto) {
    return this.customersService.create(user, dto);
  }

  @Patch(':id')
  @RequirePermissions('customers.write')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateCustomerDto) {
    return this.customersService.update(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('customers.write')
  deactivate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.customersService.deactivate(user, id);
  }
}
