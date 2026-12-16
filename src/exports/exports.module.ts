import { Module } from '@nestjs/common';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { ExportService } from './export.service';

@Module({
  controllers: [DocumentsController],
  providers: [DocumentsService, ExportService],
  exports: [DocumentsService, ExportService],
})
export class ExportsModule {}
