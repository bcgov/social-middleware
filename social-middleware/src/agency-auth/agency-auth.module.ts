import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AgencyAuthController } from './agency-auth.controller';
import { AgencyLoginService } from './agency-login.service';
import { CssOidcService } from './css-oidc.service';
import {
  AGENCY_AUTH_STRATEGY,
  AgencyAuthStrategy,
} from './strategies/agency-auth-strategy.interface';
import { AgencyDirectAuthStrategy } from './strategies/agency-direct-auth.strategy';
import { AgencyKongAuthStrategy } from './strategies/agency-kong-auth.strategy';
import { TokenBlacklistModule } from '../auth/services/token-blacklist.module';
import { AgencySessionService } from './agency-session.service';

@Module({
  imports: [TokenBlacklistModule],
  controllers: [AgencyAuthController],
  providers: [
    CssOidcService,
    AgencySessionService,
    AgencyLoginService,
    AgencyDirectAuthStrategy,
    AgencyKongAuthStrategy,
    {
      provide: AGENCY_AUTH_STRATEGY,
      inject: [ConfigService, AgencyDirectAuthStrategy, AgencyKongAuthStrategy],
      useFactory: (
        config: ConfigService,
        direct: AgencyDirectAuthStrategy,
        kong: AgencyKongAuthStrategy,
      ): AgencyAuthStrategy =>
        // Independent of the caregiver USE_KONG_OIDC; defaults to direct mode
        config.get<string>('AGENCY_USE_KONG_OIDC', 'false') === 'true'
          ? kong
          : direct,
    },
  ],
})
export class AgencyAuthModule {}
