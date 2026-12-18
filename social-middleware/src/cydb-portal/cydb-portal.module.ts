import { Module } from '@nestjs/common';
import { CydbAuthModule } from '../cydb-auth/cydb-auth.module';
import { SiebelModule } from '../siebel/siebel.module';
import { CydbPortalCacheService } from './cydb-portal-cache.service';
import { CydbPortalController } from './cydb-portal.controller';
import { CydbPortalService } from './cydb-portal.service';

@Module({
  imports: [SiebelModule, CydbAuthModule],
  controllers: [CydbPortalController],
  providers: [CydbPortalService, CydbPortalCacheService],
})
export class CydbPortalModule {}
