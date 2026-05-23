-- Relazione M:N tra Client e USP (USP applicabili al cliente)
CREATE TABLE "_ClientUSPs" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,
    CONSTRAINT "_ClientUSPs_AB_pkey" PRIMARY KEY ("A","B")
);
CREATE INDEX "_ClientUSPs_B_index" ON "_ClientUSPs"("B");
ALTER TABLE "_ClientUSPs"
  ADD CONSTRAINT "_ClientUSPs_A_fkey"
  FOREIGN KEY ("A") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "_ClientUSPs"
  ADD CONSTRAINT "_ClientUSPs_B_fkey"
  FOREIGN KEY ("B") REFERENCES "USP"("id") ON DELETE CASCADE ON UPDATE CASCADE;
