ALTER TABLE "Product" ADD COLUMN "projectManagerId" TEXT;
CREATE INDEX "Product_organisationId_projectManagerId_idx" ON "Product"("organisationId", "projectManagerId");
