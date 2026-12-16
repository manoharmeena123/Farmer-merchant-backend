import { Global, Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SequenceService } from './services/sequence.service';
import { CryptoService } from './services/crypto.service';
import { AuditService } from './services/audit.service';
import { NotificationsHelper } from './services/notifications.helper';
import { StockLedgerService } from './services/stock-ledger.service';
import { LedgerService } from './services/ledger.service';

@Global()
@Module({
  imports: [PrismaModule],
  providers: [SequenceService, CryptoService, AuditService, NotificationsHelper, StockLedgerService, LedgerService],
  exports: [SequenceService, CryptoService, AuditService, NotificationsHelper, StockLedgerService, LedgerService],
})
export class CommonModule {}
