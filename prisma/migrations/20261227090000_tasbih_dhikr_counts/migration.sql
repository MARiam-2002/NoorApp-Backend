-- How many times each phrase was said per day. New table only: existing tasbih rows are not touched.
CREATE TABLE IF NOT EXISTS "tasbih_dhikr_counts" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "dhikr" "TasbihDhikr" NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tasbih_dhikr_counts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "tasbih_dhikr_counts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "tasbih_dhikr_counts_userId_date_dhikr_key" ON "tasbih_dhikr_counts"("userId", "date", "dhikr");
