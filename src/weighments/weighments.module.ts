import { Module } from '@nestjs/common';
import { WeighmentsController } from './weighments.controller';
import { WeighmentsService } from './weighments.service';

@Module({
  controllers: [WeighmentsController],
  providers: [WeighmentsService],
  exports: [WeighmentsService],
})
export class WeighmentsModule {}
