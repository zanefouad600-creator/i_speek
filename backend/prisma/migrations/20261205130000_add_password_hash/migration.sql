-- Add passwordHash column to User table
ALTER TABLE "User" ADD COLUMN "passwordHash" TEXT;

-- Make it nullable for now (existing users), but new users must have it
-- We could add a NOT NULL constraint later after backfilling