DO $$ BEGIN CREATE TYPE "public"."HomeRailContentType" AS ENUM('SCENES'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."HomeRailKey" AS ENUM('FAVORITE_STUDIOS', 'FAVORITE_PERFORMERS', 'RECENTLY_ADDED_LIBRARY'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."HomeRailKind" AS ENUM('BUILTIN', 'CUSTOM'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."HomeRailSource" AS ENUM('STASHDB', 'STASH', 'HYBRID'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."IntegrationStatus" AS ENUM('NOT_CONFIGURED', 'CONFIGURED', 'ERROR'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."IntegrationType" AS ENUM('STASHDB', 'FANSDB', 'STASH', 'WHISPARR'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."MetadataHydrationState" AS ENUM('PENDING', 'HYDRATED', 'FAILED_RETRYABLE'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."RequestStatus" AS ENUM('REQUESTED', 'PROCESSING', 'AVAILABLE', 'FAILED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."RuntimeHealthServiceKey" AS ENUM('CATALOG', 'STASH', 'WHISPARR'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."RuntimeHealthStatus" AS ENUM('HEALTHY', 'DEGRADED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."SceneLifecycle" AS ENUM('NOT_REQUESTED', 'REQUESTED', 'DOWNLOADING', 'IMPORT_PENDING', 'AVAILABLE', 'FAILED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."SyncJobStatus" AS ENUM('IDLE', 'RUNNING', 'SUCCEEDED', 'FAILED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "AdminSession" (
	"id" text PRIMARY KEY NOT NULL,
	"userId" text NOT NULL,
	"sessionVersion" integer NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"lastSeenAt" timestamp with time zone DEFAULT now() NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "AdminUser" (
	"id" text PRIMARY KEY NOT NULL,
	"singletonKey" integer DEFAULT 1 NOT NULL,
	"username" text NOT NULL,
	"normalizedUsername" text NOT NULL,
	"passwordHash" text NOT NULL,
	"sessionVersion" integer DEFAULT 1 NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL,
	CONSTRAINT "AdminUser_singletonKey_unique" UNIQUE("singletonKey"),
	CONSTRAINT "AdminUser_normalizedUsername_unique" UNIQUE("normalizedUsername")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "HomeRail" (
	"id" text PRIMARY KEY NOT NULL,
	"key" "HomeRailKey",
	"kind" "HomeRailKind" NOT NULL,
	"source" "HomeRailSource" NOT NULL,
	"contentType" "HomeRailContentType" NOT NULL,
	"title" text NOT NULL,
	"subtitle" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"sortOrder" integer NOT NULL,
	"config" json,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL,
	CONSTRAINT "HomeRail_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "IntegrationConfig" (
	"id" text PRIMARY KEY NOT NULL,
	"type" "IntegrationType" NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"status" "IntegrationStatus" DEFAULT 'NOT_CONFIGURED' NOT NULL,
	"name" text,
	"baseUrl" text,
	"apiKey" text,
	"config" json,
	"lastHealthyAt" timestamp with time zone,
	"lastErrorAt" timestamp with time zone,
	"lastErrorMessage" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL,
	CONSTRAINT "IntegrationConfig_type_unique" UNIQUE("type")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "LibrarySceneIndex" (
	"stashSceneId" text PRIMARY KEY NOT NULL,
	"linkedStashId" text,
	"linkedCatalogRefs" text[] DEFAULT '{}' NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"imageUrl" text,
	"studioId" text,
	"studioName" text,
	"studioImageUrl" text,
	"performerIds" text[] DEFAULT '{}' NOT NULL,
	"performerNames" text[] DEFAULT '{}' NOT NULL,
	"tagIds" text[] DEFAULT '{}' NOT NULL,
	"tagNames" text[] DEFAULT '{}' NOT NULL,
	"releaseDate" text,
	"duration" integer,
	"viewUrl" text NOT NULL,
	"localCreatedAt" timestamp with time zone,
	"localUpdatedAt" timestamp with time zone,
	"hasFavoritePerformer" boolean DEFAULT false NOT NULL,
	"favoriteStudio" boolean DEFAULT false NOT NULL,
	"hasFavoriteTag" boolean DEFAULT false NOT NULL,
	"lastSyncedAt" timestamp with time zone NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "Request" (
	"id" text PRIMARY KEY NOT NULL,
	"stashId" text NOT NULL,
	"status" "RequestStatus" DEFAULT 'REQUESTED' NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL,
	CONSTRAINT "Request_stashId_unique" UNIQUE("stashId")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "RuntimeIntegrationHealth" (
	"service" "RuntimeHealthServiceKey" PRIMARY KEY NOT NULL,
	"status" "RuntimeHealthStatus" DEFAULT 'HEALTHY' NOT NULL,
	"consecutiveFailures" integer DEFAULT 0 NOT NULL,
	"lastHealthyAt" timestamp with time zone,
	"lastFailureAt" timestamp with time zone,
	"lastErrorMessage" text,
	"degradedAt" timestamp with time zone,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "SceneIndex" (
	"stashId" text PRIMARY KEY NOT NULL,
	"requestStatus" "RequestStatus",
	"requestUpdatedAt" timestamp with time zone,
	"title" text,
	"description" text,
	"imageUrl" text,
	"studioId" text,
	"studioName" text,
	"studioImageUrl" text,
	"releaseDate" text,
	"duration" integer,
	"whisparrMovieId" integer,
	"whisparrHasFile" boolean,
	"whisparrQueuePosition" integer,
	"whisparrQueueStatus" text,
	"whisparrQueueState" text,
	"whisparrErrorMessage" text,
	"stashAvailable" boolean,
	"computedLifecycle" "SceneLifecycle" DEFAULT 'NOT_REQUESTED' NOT NULL,
	"lifecycleSortOrder" integer DEFAULT 999 NOT NULL,
	"metadataHydrationState" "MetadataHydrationState" DEFAULT 'PENDING' NOT NULL,
	"metadataLastSyncedAt" timestamp with time zone,
	"metadataRetryAfterAt" timestamp with time zone,
	"whisparrLastSyncedAt" timestamp with time zone,
	"stashLastSyncedAt" timestamp with time zone,
	"lastSyncedAt" timestamp with time zone,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "SceneIndexSummary" (
	"key" text PRIMARY KEY NOT NULL,
	"indexedScenes" integer DEFAULT 0 NOT NULL,
	"acquisitionTrackedScenes" integer DEFAULT 0 NOT NULL,
	"requestedCount" integer DEFAULT 0 NOT NULL,
	"downloadingCount" integer DEFAULT 0 NOT NULL,
	"importPendingCount" integer DEFAULT 0 NOT NULL,
	"failedCount" integer DEFAULT 0 NOT NULL,
	"metadataPendingCount" integer DEFAULT 0 NOT NULL,
	"metadataRetryableCount" integer DEFAULT 0 NOT NULL,
	"lastIndexWriteAt" timestamp with time zone,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "SyncState" (
	"jobName" text PRIMARY KEY NOT NULL,
	"status" "SyncJobStatus" DEFAULT 'IDLE' NOT NULL,
	"startedAt" timestamp with time zone,
	"finishedAt" timestamp with time zone,
	"leaseUntil" timestamp with time zone,
	"cursor" text,
	"lastError" text,
	"lastSuccessAt" timestamp with time zone,
	"lastDurationMs" integer,
	"lastProcessedCount" integer,
	"lastUpdatedCount" integer,
	"lastRunReason" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'AdminSession_userId_AdminUser_id_fk'
  ) THEN
    ALTER TABLE "AdminSession" ADD CONSTRAINT "AdminSession_userId_AdminUser_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."AdminUser"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "AdminSession_expiresAt_idx" ON "AdminSession" USING btree ("expiresAt");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "HomeRail_sortOrder_idx" ON "HomeRail" USING btree ("sortOrder");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "LibrarySceneIndex_linkedStashId_idx" ON "LibrarySceneIndex" USING btree ("linkedStashId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "LibrarySceneIndex_studioId_idx" ON "LibrarySceneIndex" USING btree ("studioId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "LibrarySceneIndex_studioName_idx" ON "LibrarySceneIndex" USING btree ("studioName");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "LibrarySceneIndex_title_idx" ON "LibrarySceneIndex" USING btree ("title");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "LibrarySceneIndex_releaseDate_idx" ON "LibrarySceneIndex" USING btree ("releaseDate");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "LibrarySceneIndex_localCreatedAt_idx" ON "LibrarySceneIndex" USING btree ("localCreatedAt");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "LibrarySceneIndex_localUpdatedAt_idx" ON "LibrarySceneIndex" USING btree ("localUpdatedAt");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "LibrarySceneIndex_lastSyncedAt_idx" ON "LibrarySceneIndex" USING btree ("lastSyncedAt");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "SceneIndex_lifecycle_idx" ON "SceneIndex" USING btree ("computedLifecycle","lifecycleSortOrder","whisparrQueuePosition","requestUpdatedAt");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "SceneIndex_requestUpdatedAt_idx" ON "SceneIndex" USING btree ("requestUpdatedAt");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "SceneIndex_whisparrMovieId_idx" ON "SceneIndex" USING btree ("whisparrMovieId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "SceneIndex_metadataLastSyncedAt_idx" ON "SceneIndex" USING btree ("metadataLastSyncedAt");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "SceneIndex_whisparrLastSyncedAt_idx" ON "SceneIndex" USING btree ("whisparrLastSyncedAt");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "SceneIndex_stashLastSyncedAt_idx" ON "SceneIndex" USING btree ("stashLastSyncedAt");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "SceneIndex_lastSyncedAt_idx" ON "SceneIndex" USING btree ("lastSyncedAt");