-- ============================================================================
-- Defense-in-Depth: FORCE ROW LEVEL SECURITY + WITH CHECK Policies + Composite Indexes
-- ============================================================================
--
-- 1. Enforces both ENABLE ROW LEVEL SECURITY and FORCE ROW LEVEL SECURITY across
--    every tenant-scoped table so even table-owner connections cannot bypass RLS.
-- 2. Adds explicit WITH CHECK predicates on core tenant tables and covers
--    ProvenancePack / ProvenanceArtifact / OAuthState / WebhookEvent.
-- 3. Adds composite indexes for tenant-scoped and timestamp-ordered queries
--    used by Review Guard, Policy Engine, Provenance, and Runs APIs.
--
-- Fully idempotent: safe to re-run against existing Supabase/PostgreSQL schemas.
-- ============================================================================

-- Ensure helper function exists (idempotent)
CREATE OR REPLACE FUNCTION public.is_org_member(org_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM "OrganizationMember" m
    WHERE m."organizationId" = org_id
      AND m."userId" = auth.uid()::text
  );
$$;

-- ============================================================================
-- 1. ENABLE + FORCE ROW LEVEL SECURITY across all tenant-scoped tables
-- ============================================================================
DO $$
DECLARE
  tbl text;
  tenant_tables text[] := ARRAY[
    'User',
    'Organization',
    'OrganizationMember',
    'Repository',
    'Installation',
    'RepositoryConfig',
    'OrganizationConfig',
    'Review',
    'Test',
    'TestRun',
    'Doc',
    'Job',
    'Violation',
    'ApiKey',
    'Subscription',
    'CostTracking',
    'AuditLog',
    'AuditLogPartitioned',
    'PolicyPack',
    'PolicyRule',
    'Waiver',
    'EvidenceBundle',
    'ReadyLayerRun',
    'GovernanceRun',
    'GovernanceRunResult',
    'IntentArtifact',
    'TokenUsage',
    'ModelPerformance',
    'ModelPerformanceAggregate',
    'AggregatedInsight',
    'DataRetentionPolicy',
    'UserConsent',
    'AIAnomaly',
    'AIOptimizationSuggestion',
    'PredictiveAlert',
    'TrustVerification',
    'ProviderConfig',
    'MergeConfidenceCertificate',
    'ReadinessScoreSnapshot',
    'AIRiskExposureIndex',
    'ReviewSignal',
    'OutboxIntent',
    'PredictionFeedback',
    'RagDocument',
    'RagChunk',
    'OAuthState',
    'WebhookEvent',
    'ProvenancePack',
    'ProvenanceArtifact'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
    END IF;
  END LOOP;
END $$;

-- ============================================================================
-- 2. Explicit WITH CHECK Tenant Policies for Provenance & Core Tables
-- ============================================================================
DO $$
BEGIN
  IF to_regclass('public."ProvenancePack"') IS NOT NULL THEN
    DROP POLICY IF EXISTS "provenancepack_org_members_only" ON "ProvenancePack";
    CREATE POLICY "provenancepack_org_members_only"
      ON "ProvenancePack"
      FOR ALL
      USING (public.is_org_member("organizationId"))
      WITH CHECK (public.is_org_member("organizationId"));
  END IF;

  IF to_regclass('public."ProvenanceArtifact"') IS NOT NULL THEN
    DROP POLICY IF EXISTS "provenanceartifact_org_members_only" ON "ProvenanceArtifact";
    CREATE POLICY "provenanceartifact_org_members_only"
      ON "ProvenanceArtifact"
      FOR ALL
      USING (
        EXISTS (
          SELECT 1 FROM "ProvenancePack" p
          WHERE p.id = "ProvenanceArtifact"."packId"
            AND public.is_org_member(p."organizationId")
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1 FROM "ProvenancePack" p
          WHERE p.id = "ProvenanceArtifact"."packId"
            AND public.is_org_member(p."organizationId")
        )
      );
  END IF;

  IF to_regclass('public."OAuthState"') IS NOT NULL THEN
    DROP POLICY IF EXISTS "oauthstate_owner_only" ON "OAuthState";
    CREATE POLICY "oauthstate_owner_only"
      ON "OAuthState"
      FOR ALL
      USING (
        "userId" = auth.uid()::text
        OR public.is_org_member("organizationId")
      )
      WITH CHECK (
        "userId" = auth.uid()::text
        OR public.is_org_member("organizationId")
      );
  END IF;

  -- WebhookEvent is service-role ingress only (deny regular authenticated/anon roles by default)
  IF to_regclass('public."WebhookEvent"') IS NOT NULL THEN
    DROP POLICY IF EXISTS "webhookevent_service_role_only" ON "WebhookEvent";
    CREATE POLICY "webhookevent_service_role_only"
      ON "WebhookEvent"
      FOR ALL
      USING (current_setting('request.jwt.claim.role', true) = 'service_role')
      WITH CHECK (current_setting('request.jwt.claim.role', true) = 'service_role');
  END IF;

  -- Tighten PolicyPack & Waiver with explicit WITH CHECK to prevent cross-tenant writes
  IF to_regclass('public."PolicyPack"') IS NOT NULL THEN
    DROP POLICY IF EXISTS "policypack_org_members_only" ON "PolicyPack";
    CREATE POLICY "policypack_org_members_only"
      ON "PolicyPack"
      FOR ALL
      USING (public.is_org_member("organizationId"))
      WITH CHECK (public.is_org_member("organizationId"));
  END IF;

  IF to_regclass('public."Waiver"') IS NOT NULL THEN
    DROP POLICY IF EXISTS "waiver_org_members_only" ON "Waiver";
    CREATE POLICY "waiver_org_members_only"
      ON "Waiver"
      FOR ALL
      USING (public.is_org_member("organizationId"))
      WITH CHECK (public.is_org_member("organizationId"));
  END IF;

  IF to_regclass('public."GovernanceRun"') IS NOT NULL THEN
    DROP POLICY IF EXISTS "governancerun_org_members_only" ON "GovernanceRun";
    CREATE POLICY "governancerun_org_members_only"
      ON "GovernanceRun"
      FOR ALL
      USING (public.is_org_member("organizationId"))
      WITH CHECK (public.is_org_member("organizationId"));
  END IF;
END $$;

-- ============================================================================
-- 3. Composite Indexes for Tenant-Scoped & Timestamp-Ordered Queries
-- ============================================================================
DO $$
BEGIN
  IF to_regclass('public."PolicyPack"') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_policy_pack_org_repo_created
      ON "PolicyPack" ("organizationId", "repositoryId", "createdAt" DESC);
  END IF;

  IF to_regclass('public."Waiver"') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_waiver_org_repo_expires
      ON "Waiver" ("organizationId", "repositoryId", "expiresAt");
  END IF;

  IF to_regclass('public."EvidenceBundle"') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_evidence_bundle_review_created
      ON "EvidenceBundle" ("reviewId", "createdAt" DESC)
      WHERE "reviewId" IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_evidence_bundle_policy_created
      ON "EvidenceBundle" ("policyChecksum", "createdAt" DESC);
  END IF;

  IF to_regclass('public."GovernanceRun"') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_governance_run_org_created
      ON "GovernanceRun" ("organizationId", "createdAt" DESC);
  END IF;

  IF to_regclass('public."ProvenancePack"') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_provenance_pack_org_created
      ON "ProvenancePack" ("organizationId", "createdAt" DESC);
  END IF;

  IF to_regclass('public."TestRun"') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_test_run_repo_created
      ON "TestRun" ("repositoryId", "createdAt" DESC);
  END IF;
END $$;
