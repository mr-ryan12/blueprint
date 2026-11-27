BEGIN;

CREATE TABLE "public"."ExampleNote" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "content" VARCHAR(500) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExampleNote_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ExampleNote_content_nonblank" CHECK ("content" ~ '[^[:space:]]')
);

CREATE INDEX "ExampleNote_createdAt_id_idx"
    ON "public"."ExampleNote" ("createdAt" DESC, "id" DESC);

COMMIT;
