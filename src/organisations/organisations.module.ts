import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { OrganisationsController } from './organisations.controller';
import { MembersController } from './members.controller';
import { ExecutiveController } from './executive.controller';
@Module({ imports: [AuthModule], controllers: [OrganisationsController, MembersController, ExecutiveController] }) export class OrganisationsModule {}
