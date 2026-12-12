import { Module } from '@nestjs/common';
import { CompanyJoinController } from './company-join.controller';
import { AuthModule } from '../auth/auth.module';
import { OrganisationsController } from './organisations.controller';
import { MembersController } from './members.controller';
import { ExecutiveController } from './executive.controller';
import { ProjectManagerController } from './project-manager.controller';
import { ClientProfileController } from './client-profile.controller';
import { ClientDirectoryController } from './client-directory.controller';
import { ExecutiveClientPortfolioController } from './executive-client-portfolio.controller';
@Module({ imports: [AuthModule], controllers: [CompanyJoinController, OrganisationsController, MembersController, ExecutiveController, ProjectManagerController, ClientProfileController, ExecutiveClientPortfolioController, ClientDirectoryController] }) export class OrganisationsModule {}
