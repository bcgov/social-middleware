import { Module } from '@nestjs/common';
import { TokenBlacklistModule } from '../auth/services/token-blacklist.module';
import { SiebelModule } from '../siebel/siebel.module';
import { CydbAuthController } from './cydb-auth.controller';
import { CydbAuthService } from './cydb-auth.service';
import { CydbBcscOAuthService } from './cydb-bcsc-oauth.service';
import { CydbSessionGuard } from './cydb-session.guard';

@Module({
  imports: [SiebelModule, TokenBlacklistModule],
  controllers: [CydbAuthController],
  providers: [CydbAuthService, CydbBcscOAuthService, CydbSessionGuard],
  exports: [CydbAuthService, CydbSessionGuard],
})
export class CydbAuthModule {}
