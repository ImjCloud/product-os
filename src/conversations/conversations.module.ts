import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ConversationsController } from './conversations.controller';
import { PrivateChatsController } from './private-chats.controller';

@Module({ imports: [AuthModule], controllers: [ConversationsController, PrivateChatsController] })
export class ConversationsModule {}
