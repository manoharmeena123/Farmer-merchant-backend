import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { PaymentsService } from './payments.service';
import { CreatePaymentDto, OutstandingQueryDto, PaymentQueryDto } from './dto/payment.dto';
import { CancelTransactionDto } from '../purchases/dto/purchase.dto';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators/auth.decorators';

@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Get()
  @RequirePermissions('payments.read')
  findAll(@CurrentUser() user: AuthUser, @Query() query: PaymentQueryDto) {
    return this.paymentsService.findAll(user, query);
  }

  @Get('outstanding')
  @RequirePermissions('payments.read')
  outstanding(@CurrentUser() user: AuthUser, @Query() query: OutstandingQueryDto) {
    return this.paymentsService.outstanding(user, query);
  }

  @Get(':id')
  @RequirePermissions('payments.read')
  findOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.paymentsService.findOne(user, id);
  }

  @Post()
  @RequirePermissions('payments.write')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePaymentDto) {
    return this.paymentsService.create(user, dto);
  }

  @Post(':id/cancel')
  @RequirePermissions('payments.write')
  cancel(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: CancelTransactionDto) {
    return this.paymentsService.cancel(user, id, dto);
  }
}
