ALTER TABLE "ApprovalRequest" ADD COLUMN "submittedDocumentId" TEXT;
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_submittedDocumentId_fkey" FOREIGN KEY ("submittedDocumentId") REFERENCES "ProjectDocument"("id") ON DELETE SET NULL ON UPDATE CASCADE;
