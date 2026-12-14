import { SupportingMaterialsController } from './supporting-materials.controller';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ProjectDocumentsController } from './project-documents.controller';
@Module({ imports: [AuthModule], controllers: [ProjectDocumentsController, SupportingMaterialsController] })
export class ProjectDocumentsModule {}
