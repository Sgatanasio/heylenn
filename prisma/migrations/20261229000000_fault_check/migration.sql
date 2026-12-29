-- The fault check: which erasures are unfinished, since when, and whether the operator was told.
-- Identities and times only.
CREATE SCHEMA IF NOT EXISTS "fault_check";

CREATE TABLE "fault_check"."unfinished_erasure" (
    "kind" TEXT NOT NULL,
    "id" UUID NOT NULL,
    "since" TIMESTAMPTZ(3) NOT NULL,
    "alerted_at" TIMESTAMPTZ(3),

    CONSTRAINT "unfinished_erasure_pkey" PRIMARY KEY ("kind", "id")
);
