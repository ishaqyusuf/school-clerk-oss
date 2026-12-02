import {
  createWebsiteContentDataFromConfig,
  type WebsiteTemplateContentData,
  type WebsiteTemplateConfiguration,
  type WebsiteTenantProfile,
} from "@school-clerk/template-registry";
import { prisma } from "@school-clerk/db";
import { ModuleAccessDeniedError } from "@school-clerk/utils/module-config";
import { ACTIVE_APPLICATION_STATUSES, classroomLabel } from "@/lib/enrollment/link";
import { requireEnrollmentModules } from "../enrollment/module-access";

async function listVisibleAdmissionLinks(tenant: WebsiteTenantProfile) {
  if (!tenant.schoolProfileId) return [];

  try {
    await requireEnrollmentModules(tenant.schoolProfileId);
  } catch (error) {
    // Keep the public website available, but do not revive disabled admissions
    // through configured/demo fallback content. Database errors still propagate.
    if (error instanceof ModuleAccessDeniedError) return null;
    throw error;
  }

  const now = new Date();
  const links = await prisma.enrollmentLink.findMany({
    where: {
      schoolProfileId: tenant.schoolProfileId,
      status: "ACTIVE",
      showOnWebsite: true,
      deletedAt: null,
      AND: [
        { OR: [{ opensAt: null }, { opensAt: { lte: now } }] },
        { OR: [{ closesAt: null }, { closesAt: { gte: now } }] },
      ],
    },
    include: {
      classrooms: {
        where: { deletedAt: null },
        include: {
          classRoomDepartment: { include: { classRoom: true } },
        },
      },
    },
    orderBy: [{ opensAt: "asc" }, { createdAt: "desc" }],
  });

  if (!links.length) return [];

  const counts = await prisma.enrollmentApplication.groupBy({
    by: ["enrollmentLinkId", "classRoomDepartmentId"],
    where: {
      enrollmentLinkId: { in: links.map((link) => link.id) },
      status: { in: ACTIVE_APPLICATION_STATUSES },
      deletedAt: null,
    },
    _count: { id: true },
  });
  const linkCountMap = new Map<string, number>();
  const classroomCountMap = new Map<string, number>();

  counts.forEach((row) => {
    linkCountMap.set(
      row.enrollmentLinkId,
      (linkCountMap.get(row.enrollmentLinkId) ?? 0) + row._count.id,
    );
    classroomCountMap.set(
      `${row.enrollmentLinkId}:${row.classRoomDepartmentId}`,
      row._count.id,
    );
  });

  return links.flatMap((link) => {
    const totalUsed = linkCountMap.get(link.id) ?? 0;

    if (
      link.capacityMode === "TOTAL" &&
      link.totalCapacity &&
      totalUsed >= link.totalCapacity
    ) {
      return [];
    }

    const openClassrooms = link.classrooms.filter((classroom) => {
      if (link.capacityMode !== "PER_CLASSROOM" || !classroom.capacity) {
        return true;
      }

      const used =
        classroomCountMap.get(`${link.id}:${classroom.classRoomDepartmentId}`) ??
        0;

      return used < classroom.capacity;
    });

    if (!openClassrooms.length) return [];

    return [
      {
        id: link.id,
        title: link.title,
        href: `/enroll/${link.code}`,
        classroomCount: openClassrooms.length,
        classroomLabels: openClassrooms
          .map((classroom) => classroomLabel(classroom.classRoomDepartment))
          .filter(Boolean)
          .slice(0, 4),
        opensAt: link.opensAt?.toISOString() ?? null,
        closesAt: link.closesAt?.toISOString() ?? null,
        instructions: link.instructions ?? null,
      },
    ];
  });
}

export async function getPublicWebsiteData(
  tenant: WebsiteTenantProfile,
  config?: WebsiteTemplateConfiguration | null,
  options: { includeFallback?: boolean } = {},
): Promise<WebsiteTemplateContentData> {
  const contentData = createWebsiteContentDataFromConfig(tenant, config, options);
  const admissionLinks = await listVisibleAdmissionLinks(tenant);

  return {
    ...contentData,
    admissionLinks: admissionLinks === null
      ? []
      : admissionLinks.length
      ? admissionLinks
      : contentData.admissionLinks,
  };
}
