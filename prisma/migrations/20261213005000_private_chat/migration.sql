-- CreateTable
CREATE TABLE "PrivateChat" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "peerAId" TEXT NOT NULL,
    "peerBId" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "lastMessageId" TEXT,
    "unreadA" BOOLEAN NOT NULL DEFAULT false,
    "unreadB" BOOLEAN NOT NULL DEFAULT false,
    "followingA" BOOLEAN NOT NULL DEFAULT true,
    "followingB" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "PrivateChat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrivateChatMessage" (
    "id" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PrivateChatMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PrivateChat_organisationId_peerAId_updatedAt_idx" ON "PrivateChat"("organisationId", "peerAId", "updatedAt");

-- CreateIndex
CREATE INDEX "PrivateChat_organisationId_peerBId_updatedAt_idx" ON "PrivateChat"("organisationId", "peerBId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PrivateChat_organisationId_peerAId_peerBId_key" ON "PrivateChat"("organisationId", "peerAId", "peerBId");

-- CreateIndex
CREATE INDEX "PrivateChatMessage_chatId_createdAt_id_idx" ON "PrivateChatMessage"("chatId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PrivateChatMessage_chatId_senderId_clientId_key" ON "PrivateChatMessage"("chatId", "senderId", "clientId");

-- AddForeignKey
ALTER TABLE "PrivateChat" ADD CONSTRAINT "PrivateChat_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrivateChat" ADD CONSTRAINT "PrivateChat_peerAId_fkey" FOREIGN KEY ("peerAId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrivateChat" ADD CONSTRAINT "PrivateChat_peerBId_fkey" FOREIGN KEY ("peerBId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrivateChatMessage" ADD CONSTRAINT "PrivateChatMessage_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "PrivateChat"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrivateChatMessage" ADD CONSTRAINT "PrivateChatMessage_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The pair is unique and immutable in the API. Reject unsorted or self-pairs.
ALTER TABLE "PrivateChat" ADD CONSTRAINT "PrivateChat_ordered_pair" CHECK ("peerAId" COLLATE "C" < "peerBId" COLLATE "C");
