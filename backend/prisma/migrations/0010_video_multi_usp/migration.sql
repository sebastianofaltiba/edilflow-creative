-- CreateTable: join table for Video <-> USP many-to-many
CREATE TABLE "_VideoUSPs" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,
    CONSTRAINT "_VideoUSPs_A_fkey" FOREIGN KEY ("A") REFERENCES "USP"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "_VideoUSPs_B_fkey" FOREIGN KEY ("B") REFERENCES "Video"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "_VideoUSPs_AB_unique" ON "_VideoUSPs"("A", "B");
CREATE INDEX "_VideoUSPs_B_index" ON "_VideoUSPs"("B");

-- Migrate existing data: copy uspId relationships to join table
INSERT INTO "_VideoUSPs" ("A", "B")
SELECT "uspId", "id" FROM "Video" WHERE "uspId" IS NOT NULL;

-- Drop old foreign key and column
ALTER TABLE "Video" DROP CONSTRAINT IF EXISTS "Video_uspId_fkey";
ALTER TABLE "Video" DROP COLUMN "uspId";
