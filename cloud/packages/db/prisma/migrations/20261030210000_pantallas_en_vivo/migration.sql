-- AlterTable
ALTER TABLE "Screen" ADD COLUMN     "hubScreenId" TEXT,
ADD COLUMN     "lastState" JSONB,
ADD COLUMN     "mode" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Screen_hubId_hubScreenId_key" ON "Screen"("hubId", "hubScreenId");

