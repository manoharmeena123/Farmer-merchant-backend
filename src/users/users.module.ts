import { Module } from '@nestjs/common';
import { AuditLogsController, UsersController } from './users.controller';
import { UsersService } from './users.service';

@Module({
  controllers: [UsersController, AuditLogsController],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
