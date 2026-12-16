import { Controller, Get, Param, Query, Res, StreamableFile } from '@nestjs/common';
import { Response } from 'express';
import { DocumentsService } from './documents.service';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators/auth.decorators';

function sendPdf(res: Response, buffer: Buffer, fileName: string, download?: string) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${download === 'true' ? 'attachment' : 'inline'}; filename="${fileName}"`);
  res.setHeader('Content-Length', String(buffer.length));
  return new StreamableFile(buffer);
}

@Controller('documents')
export class DocumentsController {
  constructor(private readonly documentsService: DocumentsService) {}

  @Get('purchase/:id/receipt')
  @RequirePermissions('purchases.read')
  async purchaseReceipt(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
    @Query('download') download?: string,
  ) {
    const { buffer, fileName } = await this.documentsService.purchaseReceipt(user, id);
    return sendPdf(res, buffer, fileName, download);
  }

  @Get('sale/:id/invoice')
  @RequirePermissions('sales.read')
  async saleInvoice(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
    @Query('download') download?: string,
  ) {
    const { buffer, fileName } = await this.documentsService.saleInvoice(user, id);
    return sendPdf(res, buffer, fileName, download);
  }

  @Get('payment/:id/receipt')
  @RequirePermissions('payments.read')
  async paymentReceipt(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
    @Query('download') download?: string,
  ) {
    const { buffer, fileName } = await this.documentsService.paymentReceipt(user, id);
    return sendPdf(res, buffer, fileName, download);
  }

  @Get('weighment/:id/slip')
  @RequirePermissions('weighments.read')
  async weighmentSlip(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
    @Query('download') download?: string,
  ) {
    const { buffer, fileName } = await this.documentsService.weighmentSlip(user, id);
    return sendPdf(res, buffer, fileName, download);
  }

  @Get('farmer/:id/ledger')
  @RequirePermissions('farmers.read')
  async farmerLedger(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('download') download?: string,
  ) {
    const { buffer, fileName } = await this.documentsService.farmerLedger(user, id, from, to);
    return sendPdf(res, buffer, fileName, download);
  }

  @Get('customer/:id/ledger')
  @RequirePermissions('customers.read')
  async customerLedger(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('download') download?: string,
  ) {
    const { buffer, fileName } = await this.documentsService.customerLedger(user, id, from, to);
    return sendPdf(res, buffer, fileName, download);
  }
}
