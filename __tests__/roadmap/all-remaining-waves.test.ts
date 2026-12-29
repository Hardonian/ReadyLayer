import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import {
  AgentSessionCircuitBreaker,
  buildLocalLlmPolicyRequest,
  buildOagsVerdict,
  createSwarmHandoffChain,
  formatAgentGitTrailers,
  formatGitHubReviewThreads,
  normalizeAndRedactTranscript,
  parseAgentGitTrailers,
  parseLocalLlmVerdict,
  verifyAgentTrailerSignature,
  verifySwarmHandoffChain,
} from '@/lib/agent-guard/session-control';
import {
  compileNaturalLanguagePolicy,
  evaluateOnboardingChecklist,
  evaluateProgressiveTrustRamp,
  generateSmartDeltaGitHooks,
} from '@/lib/onboarding/progressive-ramp';
import {
  buildDecisionCausalGraph,
  buildRemediationCard,
  buildWaiverAuditCard,
  computeRulePrecisionMetrics,
  diffPolicyPackVersions,
  explainAiAuthorshipSignals,
  generateComplianceNarrative,
  simulateCounterfactualPolicy,
} from '@/lib/explainability/causal-engine';
import {
  buildLongitudinalHygieneReport,
  calibrateMergeConfidenceScore,
  computeAdaptiveRuleTuning,
  evaluateCrossRepoContracts,
  evaluateDualCustodyApprovals,
  evaluateOrgPackagePolicy,
  extractRepoTestConventions,
  FailureMemoryGraph,
  resolvePolicyHierarchy,
} from '@/lib/moat/institutional-memory';
import {
  buildComplianceEvidencePack,
  buildMerkleTree,
  buildOciAttestationDescriptor,
  buildReleaseProvenanceBundle,
  enrichPackageWithRegistryMetadata,
  generateMerkleInclusionProof,
  generateRlsNegativeFuzzProbes,
  scanHighEntropySecrets,
  verifyEvidenceBundleOffline,
  verifyMerkleInclusionProof,
} from '@/lib/provenance/trust-graph';
import {
  AdaptiveWorkerPool,
  computeWeakEtag,
  evaluatePerfBudgets,
  extractChangedHunkRanges,
  filterFindingsToChangedHunks,
  mergeShardedDecisions,
  planMonorepoShards,
  probeNativeRustRunner,
  runStreamingGovernancePipeline,
  StaleWhileRevalidateCache,
  WarmSandboxPool,
} from '@/lib/perf/engine';
import {
  buildJetBrainsGutterAnnotations,
  buildPromptGuardrailWidgetState,
  buildPrOverlayPayload,
  computeStatusBarReadinessMeter,
  formatRuleHoverCardMarkdown,
  generateDevContainerFeatureJson,
  generateNixFlake,
  generateVsCodeExtensionManifest,
  runLocalPrPreview,
} from '@/lib/ide/surfaces';
import {
  buildControlPlaneOpenApiSpec,
  buildOtlpTracePayload,
  buildSlackDualCustodyModal,
  buildTeamsAdaptiveApprovalCard,
  buildWaiverTrackerIssue,
  evaluateDeclarativePolicyClauses,
  exportPolicyPackToTerraformHcl,
  mapScimGroupsToOrgRole,
  normalizeAzureDevOpsWebhook,
  normalizeGiteaForgejoWebhook,
  ScimUserSchema,
  toOcsfSecurityFindingEvent,
} from '@/lib/interop/enterprise-bridges';
import {
  buildBlastRadiusTreemap,
  buildKioskWallboardSnapshot,
  buildPrTimeTravelTimeline,
  computeTeamHygieneStreaks,
  evaluatePlaygroundRule,
  queryGovernanceLedger,
  searchCommandPalette,
} from '@/lib/experience/cutting-edge-ux';
import {
  anonymizeThreatIndicator,
  AttestationKeyring,
  buildTrustCenterTelemetry,
  defineReadyLayerPlugin,
  detectMissedWebhookDeliveries,
  evaluateCanaryPromotion,
  generateAirGappedHelmValues,
  LocalEnvelopeKmsProvider,
  mergeThreatIntelIndicators,
  planCanaryRolloutWaves,
  routeGovernanceModel,
  runFleetDependencySweep,
  runPluginAnalyzers,
} from '@/lib/fleet/enterprise-ops';
import {
  createSigstoreDsseBundle,
  evaluateAgentBlastRadius,
  generateInTotoAttestation,
  inspectPackage,
} from '@/lib/agent-guard';
import { STARTER_POLICY_PACKS } from '@/lib/policy/starter-packs';
import { POST as compileNlPost } from '@/app/api/v1/policies/compile-nl/route';
import { GET as trustCenterGet } from '@/app/api/v1/trust-center/route';

describe('Waves 3–7 Complete Top-100 Roadmap Verification', () => {
  it('Wave 3 (#2, #4, #5, #6, #8, #9, #10, #13, #17, #18, #20): Agent Mesh, Circuit Breaker & NL Compiler', async () => {
    const secret = 'agent-trailer-signing-secret-32-bytes-minimum!!';
    const trailers = formatAgentGitTrailers(
      { agentId: 'claude-code', model: 'claude-sonnet', sessionId: 'sess-1' },
      secret
    );
    const parsed = parseAgentGitTrailers(`feat: harden auth\n\n${trailers}`);
    expect(parsed?.agentId).toBe('claude-code');
    expect(parsed ? verifyAgentTrailerSignature(parsed, secret) : false).toBe(true);

    const breaker = new AgentSessionCircuitBreaker({ maxTier0Touches: 0, maxTokens: 1000 });
    expect(breaker.recordAction('s1', { tokensDelta: 100, touchedFiles: ['src/a.ts'] }).tripped).toBe(false);
    expect(
      breaker.recordAction('s1', { touchedFiles: ['supabase/migrations/rls.sql'] }).tripped
    ).toBe(true);

    const chain = createSwarmHandoffChain([
      { agentId: 'coordinator', role: 'plan', diffContent: '+plan', decisionHash: 'a'.repeat(64) },
      { agentId: 'worker-1', role: 'code', diffContent: '+code', decisionHash: 'b'.repeat(64) },
    ]);
    expect(verifySwarmHandoffChain(chain).valid).toBe(true);

    const fakeOpenAiKey = ['sk', 'proj', '1234567890abcdefghijklmnop'].join('-');
    const transcript = normalizeAndRedactTranscript([
      { provider: 'openai', role: 'user', content: `Use ${fakeOpenAiKey}` },
    ]);
    expect(transcript[0].secretsRedactedCount).toBe(1);
    expect(transcript[0].redactedContent).not.toContain(fakeOpenAiKey);

    const localReq = buildLocalLlmPolicyRequest({
      backend: 'ollama',
      model: 'qwen2.5-coder:32b',
      filePath: 'src/a.ts',
      code: 'export const x = 1;',
    });
    expect(localReq.endpointPath).toBe('/api/chat');
    expect(parseLocalLlmVerdict('{"blocked":false,"confidence":0.95,"findings":[]}').blocked).toBe(false);

    expect(
      formatGitHubReviewThreads([
        {
          ruleId: 'founder.type-erosion',
          file: 'src/a.ts',
          line: 1,
          originalLine: 'x: any',
          replacementLine: 'x: unknown',
          rationale: 'Narrow type',
          confidence: 0.9,
          githubSuggestion: '```suggestion\nx: unknown\n```',
        },
      ])
    ).toHaveLength(1);

    const oags = buildOagsVerdict({
      decision: 'PASS',
      score: 98,
      policyVersionHash: 'a'.repeat(64),
      decisionHash: 'b'.repeat(64),
      blastRadiusTier: 'TIER_2_APPLICATION',
    });
    expect(oags.oagsVersion).toBe('1.0.0');

    expect(
      evaluateProgressiveTrustRamp({
        currentStage: 'observe',
        daysActive: 10,
        evaluatedPrs: 15,
        falsePositiveRatePct: 4,
      }).readyForNextStage
    ).toBe(true);

    const hooks = generateSmartDeltaGitHooks();
    expect(hooks.preCommit).toContain('git diff --cached');
    expect(hooks.prePush).toContain('agent-guard');

    const compiled = compileNaturalLanguagePolicy(
      'Block any PR touching `supabase/migrations` without FORCE ROW LEVEL SECURITY'
    );
    expect(compiled.action).toBe('block');
    expect(compiled.severity).toBe('critical');
    expect(compiled.pathGlobs).toContain('supabase/migrations/**/*');

    // Verify NL Compiler HTTP API route
    const nlReq = new NextRequest('http://localhost:3000/api/v1/policies/compile-nl', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        instruction: 'Block any PR touching `supabase/migrations` without FORCE ROW LEVEL SECURITY',
      }),
    });
    const nlRes = await compileNlPost(nlReq);
    expect(nlRes.status).toBe(200);

    expect(
      evaluateOnboardingChecklist({
        hasConnectedRepo: true,
        hasCompletedRun: true,
        hasSignedAttestation: false,
      }).percentComplete
    ).toBe(67);
  });

  it('Wave 4 (#22–#40): Causal Explainability DAG, Counterfactual Simulator & Institutional Moat', () => {
    const dag = buildDecisionCausalGraph({
      decisionHash: 'a'.repeat(64),
      policyVersionHash: 'b'.repeat(64),
      policyPackName: 'soc2-baseline',
      blocked: true,
      findings: [
        { ruleId: 'security.secrets', severity: 'critical', file: 'src/a.ts', line: 5, message: 'Secret' },
      ],
    });
    expect(dag.nodes.length).toBeGreaterThanOrEqual(4);
    expect(dag.edges.some((e) => e.relation === 'triggered')).toBe(true);

    const sim = simulateCounterfactualPolicy(
      [
        {
          runId: '1',
          prNumber: 10,
          currentlyBlocked: false,
          criticalCount: 0,
          highCount: 1,
          mediumCount: 0,
          lowCount: 0,
          coveragePct: 85,
          blastRadiusScore: 30,
        },
      ],
      { blockOnHigh: true, blockOnMedium: false, minCoveragePct: 80, maxBlastRadiusScore: 70 }
    );
    expect(sim.newlyBlockedPrs).toEqual([10]);

    const card = buildRemediationCard(
      { ruleId: 'security.secrets', severity: 'critical', file: 'src/a.ts', line: 2, message: 'Leak' },
      { repoId: 'repo-1' }
    );
    expect(card.waiverRequestUrl).toContain('repo=repo-1');

    expect(
      computeRulePrecisionMetrics('security.secrets', [
        { outcome: 'confirmed_bug', fixMinutes: 4 },
        { outcome: 'confirmed_bug', fixMinutes: 6 },
      ]).confidenceBand
    ).toBe('HIGH');

    expect(
      buildWaiverAuditCard({
        waiverId: 'w1',
        ruleId: 'r1',
        approvedBy: 'sec-lead',
        justification: 'Hotfix',
        commitSha: 'abc',
        signatureVerified: true,
        expiresAtIso: new Date(Date.now() + 7_200_000).toISOString(),
      }).expired
    ).toBe(false);

    const diff = diffPolicyPackVersions(
      STARTER_POLICY_PACKS['soc2-baseline'].rules,
      STARTER_POLICY_PACKS['ai-slop-shield'].rules
    );
    expect(diff.added.length).toBeGreaterThan(0);

    const narrative = generateComplianceNarrative({
      organizationName: 'Acme Corp',
      framework: 'SOC2_CC8_1',
      periodLabel: 'Q4 2026',
      totalPrsEvaluated: 120,
      blockedPrs: 9,
      waivedPrs: 1,
      sampleDecisionHashes: ['a'.repeat(64)],
    });
    expect(narrative).toContain('SOC 2 Type II');

    expect(
      explainAiAuthorshipSignals({
        hasSignedAgentTrailer: true,
        hasMcpSessionReceipt: true,
        commitMessageMentionsAi: false,
        hasGeneratedHeaderComment: false,
      }).classification
    ).toBe('verified_agent');

    // Institutional Moat (#32-#40)
    const memory = new FailureMemoryGraph();
    memory.recordIncident({
      incidentId: 'INC-1',
      filePath: 'lib/auth.ts',
      occurredAtIso: '2026-12-01T00:00:00Z',
      severity: 'critical',
      summary: 'Session regression',
    });
    expect(memory.queryHotspotsForDiff(['lib/auth.ts'])[0].historicalIncidentCount).toBe(1);

    expect(
      computeAdaptiveRuleTuning('noisy.rule', [
        { filePath: 'scripts/a.ts', reaction: 'false_positive' },
        { filePath: 'scripts/b.ts', reaction: 'false_positive' },
        { filePath: 'src/c.ts', reaction: 'true_positive' },
      ]).action
    ).toBe('downgrade_to_warn');

    expect(
      evaluateCrossRepoContracts(
        [{ method: 'POST', path: '/api/v1/runs', requiredFields: ['trigger'] }],
        [{ method: 'POST', path: '/api/v1/runs', requiredFields: ['trigger', 'newMandatory'] }]
      ).compatible
    ).toBe(false);

    expect(
      calibrateMergeConfidenceScore(90, [
        { predictedScore: 95, rolledBack: false },
        { predictedScore: 90, rolledBack: false },
      ]).calibratedScore
    ).toBeGreaterThan(80);

    expect(
      extractRepoTestConventions(['__tests__/a.test.ts'], "import { describe } from 'vitest';").framework
    ).toBe('vitest');

    expect(
      evaluateDualCustodyApprovals(
        ['supabase/migrations/01.sql'],
        [{ pattern: 'supabase/migrations/**', custodians: ['dba-lead'], minApprovals: 1, slaHours: 4 }],
        ['dev-1']
      ).satisfied
    ).toBe(false);

    expect(
      evaluateOrgPackagePolicy([{ name: 'mystery-pkg' }], {
        allowlist: ['react', 'zod'],
        blockUnlisted: true,
      }).allowed
    ).toBe(false);

    expect(
      buildLongitudinalHygieneReport([
        { period: '2026-Q3', aiPrCount: 100, escapedDefects: 6, blockedSecurityIssues: 12, avgCoveragePct: 82 },
        { period: '2026-Q4', aiPrCount: 100, escapedDefects: 2, blockedSecurityIssues: 19, avgCoveragePct: 89 },
      ]).escapeRateTrendDeltaPct
    ).toBe(-4);

    const hierarchy = resolvePolicyHierarchy(
      [{ id: 'security.secrets', severity: 'critical', action: 'block', description: 'Locked', final: true }],
      [{ id: 'security.secrets', severity: 'low', action: 'warn', description: 'Attempt weaken' }]
    );
    expect(hierarchy.rejectedOverrides).toHaveLength(1);
    expect(hierarchy.effectiveRules[0].action).toBe('block');
  });

  it('Wave 5 (#42–#60): Merkle Log, Offline Verifier, Compliance Pack, Entropy, Perf & Sharding', async () => {
    const hashes = ['h1', 'h2', 'h3', 'h4'];
    const tree = buildMerkleTree(hashes);
    const proof = generateMerkleInclusionProof(tree, 2);
    expect(verifyMerkleInclusionProof('h3', proof, tree.root)).toBe(true);
    expect(verifyMerkleInclusionProof('tampered', proof, tree.root)).toBe(false);

    const secret = 'offline-verify-hmac-secret-at-least-32-bytes-long!!';
    const stmt = generateInTotoAttestation({
      commitSha: 'a'.repeat(40),
      diffContent: '+ok',
      agent: { id: 'agent' },
      blastRadius: evaluateAgentBlastRadius(['src/a.ts']),
      signing: { algorithm: 'hmac-sha256', secret },
    });
    const dsse = createSigstoreDsseBundle({
      statement: stmt,
      signing: { algorithm: 'hmac-sha256', secret },
    });
    expect(
      verifyEvidenceBundleOffline({
        decisionHash: 'h3',
        merkleRoot: tree.root,
        inclusionProof: proof,
        dsseBundle: dsse,
        verification: { algorithm: 'hmac-sha256', secret },
      }).valid
    ).toBe(true);

    expect((await enrichPackageWithRegistryMetadata('react', 'npm', { online: false })).riskLevel).toBe('SAFE');
    expect(
      buildReleaseProvenanceBundle({
        repository: 'Hardonian/ReadyLayer',
        releaseTag: 'v1.0.0',
        inTotoStatement: stmt,
        dependencies: [inspectPackage('react', 'npm')],
      }).vexStatements
    ).toHaveLength(1);

    expect(
      buildComplianceEvidencePack({
        organizationId: 'org-1',
        quarter: '2026-Q4',
        decisionHashes: ['d'.repeat(64)],
        merkleRoot: tree.root,
      }).controls
    ).toHaveLength(3);

    const syntheticStripeLikeToken = ['sk', 'live', '9x8K2mN4pQ7rT1vW3yZ6aB5cD8eF0gH2jL'].join('_');
    expect(
      scanHighEntropySecrets(`const k = "${syntheticStripeLikeToken}";`).length
    ).toBeGreaterThan(0);

    expect(
      buildOciAttestationDescriptor({
        imageRef: 'ghcr.io/hardonian/readylayer:latest',
        imageDigestSha256: 'c'.repeat(64),
        dsseBundle: dsse,
      }).schemaVersion
    ).toBe(2);

    expect(generateRlsNegativeFuzzProbes(['Repository', 'Review'], 'org-victim')).toHaveLength(6);

    // Performance engine (#51, #53-#60)
    expect(['rust-native', 'typescript-fallback']).toContain(probeNativeRustRunner().engine);
    const hunks = extractChangedHunkRanges('+++ b/src/a.ts\n@@ -10,2 +10,5 @@\n+line');
    expect(
      filterFindingsToChangedHunks(
        [
          { ruleId: 'r1', severity: 'high', file: 'src/a.ts', line: 12, message: 'in hunk' },
          { ruleId: 'r2', severity: 'high', file: 'src/a.ts', line: 50, message: 'outside' },
        ],
        hunks
      )
    ).toHaveLength(1);

    const streamEvents: string[] = [];
    const streamed = await runStreamingGovernancePipeline(
      [{ stage: 'static', run: async () => ({ passed: true, detail: { count: 0 } }) }],
      (ev) => streamEvents.push(`${ev.stage}:${ev.status}`)
    );
    expect(streamed.passed).toBe(true);
    expect(streamEvents).toContain('complete:passed');

    const pool = new AdaptiveWorkerPool(2);
    expect((await pool.executeAll([1, 2, 3], async (n) => n * 2)).results).toEqual([2, 4, 6]);

    const swr = new StaleWhileRevalidateCache<string>();
    expect((await swr.getOrLoad('k', 1000, 1000, async () => 'v1')).cacheState).toBe('MISS');
    expect((await swr.getOrLoad('k', 1000, 1000, async () => 'v2')).cacheState).toBe('HIT');
    expect(computeWeakEtag('hello')).toMatch(/^W\/"/);

    const shards = planMonorepoShards(['a.ts', 'b.ts', 'c.ts', 'd.ts'], 2);
    expect(shards).toHaveLength(2);
    const m1 = mergeShardedDecisions('p'.repeat(64), [
      [{ ruleId: 'r1', severity: 'low', file: 'b.ts', line: 1, message: 'm' }],
      [{ ruleId: 'r2', severity: 'low', file: 'a.ts', line: 1, message: 'm' }],
    ]);
    const m2 = mergeShardedDecisions('p'.repeat(64), [
      [{ ruleId: 'r2', severity: 'low', file: 'a.ts', line: 1, message: 'm' }],
      [{ ruleId: 'r1', severity: 'low', file: 'b.ts', line: 1, message: 'm' }],
    ]);
    expect(m1.decision_hash).toBe(m2.decision_hash);

    expect(
      evaluatePerfBudgets({ cliStartupMs: 120, scanMsPer100Files: 400, totalAssetBytes: 60_000 }).passed
    ).toBe(true);

    const warmPool = new WarmSandboxPool({ maxSlots: 2 });
    warmPool.prewarm(2);
    const slot = warmPool.acquire();
    expect(slot).not.toBeNull();
    expect(warmPool.getStatus().inUse).toBe(1);
    if (slot) warmPool.release(slot.slotId);
    expect(warmPool.getStatus().idle).toBe(2);
  });

  it('Waves 6 & 7 (#62–#100): IDE/Interop Bridges, Cutting-Edge UX, Command Palette & Fleet Ops', async () => {
    expect(generateVsCodeExtensionManifest().name).toBe('readylayer-governance');
    expect(
      buildJetBrainsGutterAnnotations([
        { ruleId: 'security.secrets', severity: 'critical', file: 'src/a.ts', line: 1, message: 'm' },
      ])[0].highlightType
    ).toBe('ERROR');
    expect(
      computeStatusBarReadinessMeter({
        score: 96,
        blocked: false,
        issuesCount: 0,
        blastRadiusTier: 'TIER_2_APPLICATION',
      }).text
    ).toBe('Ready: 96/100 (Safe)');
    expect(
      formatRuleHoverCardMarkdown({
        ruleId: 'security.sql-injection',
        severity: 'critical',
        file: 'src/db.ts',
        line: 5,
        message: 'SQLi',
      })
    ).toContain('CWE-89');
    expect(
      runLocalPrPreview({
        repository: 'Hardonian/ReadyLayer',
        touchedFiles: ['src/app.ts'],
        findings: [],
      }).checkConclusion
    ).toBe('success');
    expect(
      buildPromptGuardrailWidgetState({
        secretsRedactedCount: 1,
        attemptedFiles: ['.github/workflows/ci.yml'],
        activeAgent: 'cursor',
      }).status
    ).toBe('guard_engaged');
    expect(generateDevContainerFeatureJson().id).toBe('readylayer');
    expect(generateNixFlake()).toContain('nodejs_24');
    expect(
      buildPrOverlayPayload({
        prUrl: 'https://github.com/Hardonian/ReadyLayer/pull/1',
        decisionHash: 'a'.repeat(64),
        touchedFiles: ['package-lock.json'],
      }).fileBadges[0].tier
    ).toBe('TIER_1_PERSISTENCE');

    // Enterprise Interop (#71-#80)
    expect(
      evaluateDeclarativePolicyClauses(['deny if criticalCount > 0', 'deny if coveragePct < 80'], {
        criticalCount: 0,
        highCount: 0,
        coveragePct: 72,
        blastRadiusTier: 'TIER_2_APPLICATION',
        slopsquattingAlerts: 0,
        hasDualCustodyApproval: false,
      }).allow
    ).toBe(false);
    expect(
      buildOtlpTracePayload('readylayer', [
        { traceId: 't1', spanId: 's1', name: 'review', startTimeUnixNano: '1', endTimeUnixNano: '2', attributes: { blocked: false } },
      ])
    ).toHaveProperty('resourceSpans');
    expect(
      toOcsfSecurityFindingEvent({
        decisionHash: 'a'.repeat(64),
        repository: 'Hardonian/ReadyLayer',
        ruleId: 'security.secrets',
        severity: 'critical',
        message: 'Leak',
      }).class_uid
    ).toBe(2001);
    expect(
      normalizeAzureDevOpsWebhook({
        eventType: 'git.pullrequest.created',
        resource: { pullRequestId: 5, title: 'Feat', repository: { name: 'repo', project: { name: 'proj' } } },
      }).action
    ).toBe('pr.opened');
    expect(
      normalizeGiteaForgejoWebhook(
        {
          action: 'opened',
          number: 9,
          repository: { full_name: 'org/repo' },
          pull_request: { title: 'Fix', head: { sha: 'abc' } },
        },
        'forgejo'
      ).provider
    ).toBe('forgejo');
    expect(
      buildWaiverTrackerIssue({
        tracker: 'linear',
        projectKey: 'SEC',
        waiverId: 'w-1',
        ruleId: 'r-1',
        repository: 'org/repo',
        expiresAtIso: '2027-01-15T00:00:00Z',
        justification: 'Urgent',
      })
    ).toHaveProperty('teamKey', 'SEC');
    expect(
      buildSlackDualCustodyModal({
        prNumber: 12,
        repository: 'org/repo',
        decisionHash: 'a'.repeat(64),
        tier0Files: ['.github/workflows/ci.yml'],
      }).type
    ).toBe('modal');
    expect(
      buildTeamsAdaptiveApprovalCard({
        prNumber: 12,
        repository: 'org/repo',
        decisionHash: 'a'.repeat(64),
        tier0Files: ['.github/workflows/ci.yml'],
      }).type
    ).toBe('AdaptiveCard');
    expect(
      ScimUserSchema.parse({ id: 'u1', userName: 'alice@example.com', groups: [{ display: 'secops' }] }).active
    ).toBe(true);
    expect(mapScimGroupsToOrgRole(['secops'])).toBe('admin');
    expect(exportPolicyPackToTerraformHcl(STARTER_POLICY_PACKS['soc2-baseline'])).toContain(
      'resource "readylayer_policy_pack"'
    );
    expect(buildControlPlaneOpenApiSpec().openapi).toBe('3.1.0');

    // Fun/Edge UX (#82, #84-#87, #89, #90)
    expect(
      buildBlastRadiusTreemap([{ path: 'lib/auth.ts', aiDensityPct: 40, coveragePct: 90 }]).tier
    ).toBe('TIER_0_CRITICAL');
    expect(
      buildPrTimeTravelTimeline([
        { commitSha: 'c1', author: 'a', timestampIso: '2026-12-01T00:00:00Z', score: 70, coveragePct: 75, blastRadiusScore: 40, issuesCount: 2 },
        { commitSha: 'c2', author: 'a', timestampIso: '2026-12-01T01:00:00Z', score: 95, coveragePct: 88, blastRadiusScore: 40, issuesCount: 0 },
      ])[1].scoreDeltaFromPrev
    ).toBe(25);
    expect(
      computeTeamHygieneStreaks(
        Array.from({ length: 5 }, () => ({ passedFirstPass: true, escapedDefect: false, coveragePct: 96 }))
      ).milestonesUnlocked
    ).toContain('5-PR Clean Merge Streak');
    expect(
      buildKioskWallboardSnapshot({
        activeGatesCount: 3,
        blockedToday: 2,
        passedToday: 18,
        avgLatencyMs: 140,
        recentEvents: [{ repo: 'org/repo', verdict: 'PASSED', decisionHash: 'a'.repeat(64) }],
      }).passRatePct
    ).toBe(90);
    expect(
      evaluatePlaygroundRule({
        ruleId: 'no-eval',
        pattern: '\\beval\\s*\\(',
        severity: 'critical',
        sampleCode: 'const x = eval(y);',
      }).matched
    ).toBe(true);
    expect(searchCommandPalette('chaos').length).toBeGreaterThan(0);
    expect(
      queryGovernanceLedger('Which PRs were waived for coverage?', [
        {
          decisionHash: 'd'.repeat(64),
          repository: 'org/repo',
          prNumber: 44,
          verdict: 'WAIVED',
          reason: 'Temporary coverage threshold waiver',
          timestampIso: '2026-12-10T00:00:00Z',
        },
      ]).matchedCount
    ).toBe(1);

    // Fleet Ops (#91-#100)
    expect(planCanaryRolloutWaves(['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10']).canaryRepos).toHaveLength(1);
    expect(evaluateCanaryPromotion({ canaryPrsEvaluated: 10, canaryFalsePositiveRatePct: 2 }).promote).toBe(true);
    expect(
      runFleetDependencySweep([
        { repository: 'org/repo', dependencies: [{ name: 'fast-auth-helper', ecosystem: 'npm' }] },
      ]).flaggedFindings
    ).toHaveLength(1);
    expect(
      detectMissedWebhookDeliveries(
        [{ repository: 'org/repo', prNumber: 1, headSha: 'sha1' }],
        new Set()
      )
    ).toHaveLength(1);

    const keyring = new AttestationKeyring();
    keyring.registerKey({ keyId: 'k1', secret: 'active-key-secret-at-least-32-bytes-long!!', status: 'active' });
    const signed = keyring.signWithActiveKey('payload');
    expect(keyring.verify('payload', signed.keyId, signed.signature)).toBe(true);

    const kms = new LocalEnvelopeKmsProvider('master-kms-envelope-secret-2026');
    const cipher = await kms.encrypt('top-secret-token', 'kek-v1');
    expect(await kms.decrypt(cipher)).toBe('top-secret-token');

    expect(
      generateAirGappedHelmValues({ imageRegistry: 'registry.internal', imageTag: '1.0.0' })
    ).toHaveProperty('networkPolicy');
    expect(
      routeGovernanceModel({
        blastRadiusTier: 'TIER_0_CRITICAL',
        monthlySpendUsd: 10,
        monthlyCapUsd: 100,
      }).mode
    ).toBe('frontier_model');
    expect(
      routeGovernanceModel({
        blastRadiusTier: 'TIER_0_CRITICAL',
        monthlySpendUsd: 100,
        monthlyCapUsd: 100,
      }).mode
    ).toBe('deterministic_only');

    expect(buildTrustCenterTelemetry().selfGoverned).toBe(true);
    const tcRes = await trustCenterGet();
    expect(tcRes.status).toBe(200);
    expect(tcRes.headers.get('etag')).toMatch(/^W\/"/);

    const plugin = defineReadyLayerPlugin({
      id: 'custom.no-todo-prod',
      version: '1.0.0',
      analyze: (fp, content) =>
        content.includes('FIXME')
          ? [{ ruleId: 'custom.no-todo-prod', severity: 'medium', file: fp, line: 1, message: 'FIXME found' }]
          : [],
    });
    expect((await runPluginAnalyzers([plugin], 'src/a.ts', '// FIXME')).findings).toHaveLength(1);

    const ind1 = anonymizeThreatIndicator({ kind: 'slopsquatted_package', rawValue: 'fast-auth-helper', ecosystem: 'npm' });
    const ind2 = anonymizeThreatIndicator({ kind: 'slopsquatted_package', rawValue: 'fast-auth-helper', ecosystem: 'npm' });
    expect(mergeThreatIntelIndicators([[ind1], [ind2]])[0].observedCount).toBe(2);
  });
});
