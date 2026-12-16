import { Module } from '@nestjs/common';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { ExportsModule } from '../exports/exports.module';
import { InventoryModule } from '../inventory/inventory.module';

@Module({
  imports: [ExportsModule, InventoryModule],
  controllers: [ReportsController],
  providers: [ReportsService],
  exports: [ReportsService],
})
export class ReportsModule {}
