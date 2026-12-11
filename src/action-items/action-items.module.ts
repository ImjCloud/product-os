import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ActionItemsController } from './action-items.controller';
import { TaskReviewController } from './task-review.controller';
@Module({ imports: [AuthModule], controllers: [ActionItemsController, TaskReviewController] }) export class ActionItemsModule {}
