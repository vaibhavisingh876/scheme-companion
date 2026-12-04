import prisma from "../config/prisma.js";
import { candidateCache } from "../utils/cache.js";

const SCHEME_LIST_SELECT = {
  id: true,
  name: true,
  description: true,
  benefits: true,
  eligibility: true,
  category: true,
  ministry: true,
  state: true,
  isScholarship: true,
  schemeFor: true,
  applicationLink: true,
  sourceUrl: true,
  tags: true,
  documentsRequired: true,
  externalId: true,
};

/**
 * GET /api/schemes — paginated list of all active schemes
 */
export const getAllSchemes = async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 50, 100));
  const skip = (page - 1) * limit;

  const cachedSchemes = candidateCache.get("active");
  if (cachedSchemes?.length) {
    const newestFirst = [...cachedSchemes].sort(
      (a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)
    );
    const schemes = newestFirst.slice(skip, skip + limit);
    return res.status(200).json({
      success: true,
      schemes,
      count: schemes.length,
      meta: {
        total: newestFirst.length,
        page,
        limit,
        totalPages: Math.ceil(newestFirst.length / limit),
        cached: true,
      },
    });
  }

  try {
    const [schemes, total] = await prisma.$transaction([
      prisma.scheme.findMany({
        where: { isActive: true },
        select: SCHEME_LIST_SELECT,
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
      }),
      prisma.scheme.count({ where: { isActive: true } }),
    ]);

    return res.status(200).json({
      success: true,
      schemes,
      count: schemes.length,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("getAllSchemes Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load schemes.",
      schemes: [],
      count: 0,
    });
  }
};
