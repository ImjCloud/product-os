ALTER TABLE "Product" ADD COLUMN "leadAnalystId" TEXT, ADD COLUMN "assistantAnalystId" TEXT;
ALTER TABLE "ClientOpportunity" ADD COLUMN "productId" TEXT;
CREATE UNIQUE INDEX "ClientOpportunity_productId_key" ON "ClientOpportunity"("productId");
ALTER TABLE "ClientOpportunity" ADD CONSTRAINT "ClientOpportunity_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;
