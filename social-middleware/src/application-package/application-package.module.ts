import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from 'src/auth/auth.module';
import { HouseholdModule } from 'src/household/household.module';
import {
  ApplicationPackage,
  ApplicationPackageSchema,
} from 'src/application-package/schema/application-package.schema';
import { ApplicationPackageService } from './services/application-package.service';
import { ApplicationPackageController } from './application-package.controller';
import { ApplicationPackageQueueModule } from './queue/application-package-queue.module';
import { ApplicationPackageSchedulerService } from './services/application-package-scheduler.service';
import { ApplicationFormModule } from '../application-form/application-form.module';
import { SiebelModule } from '../siebel/siebel.module';
import { CommonModule } from '../common/common.module';
import { AuthListener } from './listeners/auth.listener';
import { AttachmentsModule } from '../attachments/attachments.module';
import { NotificationModule } from '../notifications/notification.module';
import { ResourceCaseModule } from 'src/resource-case/resource-case.module';
import { IcmStageProcessor } from './queue/icm-stage.processor';
import { IcmStageQueueModule } from './queue/icm-stage-queue.module';
import { IcmStageSchedulerService } from './services/icm-stage-scheduler.service';
import { CaregiverInvitationService } from './services/caregiver-invitation.service';
import { BcscSyncService } from './services/bcsc-sync.service';
import { ProspectService } from './services/prospect.service';
import { SrAttachmentService } from './services/sr-attachment.service';
import { ScreeningSrService } from './services/screening-sr.service';
import { KinshipReferralProcessor } from './queue/kinship-referral.processor';
import { KinshipReferralQueueModule } from './queue/kinship-referral-queue.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ApplicationPackage.name, schema: ApplicationPackageSchema },
    ]),
    ApplicationFormModule,
    HouseholdModule,
    AuthModule,
    SiebelModule,
    CommonModule,
    AttachmentsModule,
    NotificationModule,
    IcmStageQueueModule,
    KinshipReferralQueueModule,
    ResourceCaseModule,
    forwardRef(() => ApplicationPackageQueueModule),
  ],
  controllers: [ApplicationPackageController],
  providers: [
    ApplicationPackageService,
    ProspectService,
    SrAttachmentService,
    ScreeningSrService,
    AuthListener,
    ApplicationPackageSchedulerService,
    BcscSyncService,
    CaregiverInvitationService,
    IcmStageSchedulerService,
    IcmStageProcessor,
    KinshipReferralProcessor,
  ],
  exports: [
    ApplicationPackageService,
    ApplicationFormModule,
    HouseholdModule,
    ProspectService,
    ScreeningSrService,
  ],
})
export class ApplicationPackageModule {}
