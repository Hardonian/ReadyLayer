/**
 * Evidence Bundle List API
 *
 * GET /api/v1/evidence - List evidence bundles (database-level tenant isolation)
 */

import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '../../../../lib/prisma';
import { logger } from '../../../../observability/logging';
import { requireAuth } from '../../../../lib/auth';
import { createAuthzMiddleware } from '../../../../lib/authz';

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;

/**
 * GET /api/v1/evidence
 * List evidence bundles scoped strictly at the database query layer.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const requestId = request.headers.get('x-request-id') || `req_${Date.now()}`;
  const log = logger.child({ requestId });

  try {
    const user = await requireAuth(request);

    const authzResponse = await createAuthzMiddleware({
      requiredScopes: ['read'],
    })(request);
    if (authzResponse) {
      return authzResponse;
    }

    const { searchParams } = new URL(request.url);
    const organizationId = searchParams.get('organizationId');
    const repositoryId = searchParams.get('repositoryId');
    const reviewId = searchParams.get('reviewId');
    const testId = searchParams.get('testId');
    const docId = searchParams.get('docId');
    const policyChecksum = searchParams.get('policyChecksum');

    const rawLimit = Number.parseInt(searchParams.get('limit') || String(DEFAULT_LIMIT), 10);
    const rawOffset = Number.parseInt(searchParams.get('offset') || '0', 10);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(MAX_LIMIT, Math.max(1, rawLimit))
      : DEFAULT_LIMIT;
    const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;

    // Resolve user's organization memberships for strict tenant scoping
    const memberships = await prisma.organizationMember.findMany({
      where: { userId: user.id },
      select: { organizationId: true },
    });
    const userOrgIds = memberships.map((m) => m.organizationId);

    if (userOrgIds.length === 0) {
      return NextResponse.json({
        evidence: [],
        pagination: { total: 0, limit, offset, hasMore: false },
      });
    }

    // Fail closed if caller requests an organization they do not belong to
    if (organizationId && !userOrgIds.includes(organizationId)) {
      return NextResponse.json(
        {
          error: {
            code: 'FORBIDDEN',
            message: 'Access denied to requested organization',
          },
        },
        { status: 403 }
      );
    }

    const scopedOrgIds = organizationId ? [organizationId] : userOrgIds;
    const repoScope: Prisma.RepositoryWhereInput = repositoryId
      ? { id: repositoryId, organizationId: { in: scopedOrgIds } }
      : { organizationId: { in: scopedOrgIds } };

    // Push tenant & repository scope directly into SQL WHERE to prevent cross-tenant row fetches
    const where: Prisma.EvidenceBundleWhereInput = {
      ...(reviewId ? { reviewId } : {}),
      ...(testId ? { testId } : {}),
      ...(docId ? { docId } : {}),
      ...(policyChecksum ? { policyChecksum } : {}),
      OR: [
        { review: { is: { repository: repoScope } } },
        { test: { is: { repository: repoScope } } },
        { doc: { is: { repository: repoScope } } },
      ],
    };

    const [bundles, total] = await Promise.all([
      prisma.evidenceBundle.findMany({
        where,
        take: limit,
        skip: offset,
        select: {
          id: true,
          reviewId: true,
          testId: true,
          docId: true,
          inputsMetadata: true,
          rulesFired: true,
          deterministicScore: true,
          policyChecksum: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.evidenceBundle.count({ where }),
    ]);

    return NextResponse.json({
      evidence: bundles.map((bundle) => ({
        id: bundle.id,
        reviewId: bundle.reviewId,
        testId: bundle.testId,
        docId: bundle.docId,
        inputsMetadata: bundle.inputsMetadata,
        rulesFired: bundle.rulesFired,
        deterministicScore: Number(bundle.deterministicScore),
        policyChecksum: bundle.policyChecksum,
        createdAt: bundle.createdAt,
      })),
      pagination: {
        total,
        limit,
        offset,
        hasMore: offset + bundles.length < total,
      },
    });
  } catch (error) {
    log.error(error, 'Failed to list evidence bundles');
    return NextResponse.json(
      {
        error: {
          code: 'LIST_EVIDENCE_FAILED',
          message: 'Failed to list evidence bundles',
        },
      },
      { status: 500 }
    );
  }
}
