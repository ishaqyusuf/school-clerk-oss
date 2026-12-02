import type { Prisma } from "@school-clerk/db";

export const ACTIVE_APPLICATION_STATUSES = [
  "SUBMITTED",
  "UNDER_REVIEW",
  "APPROVED",
] satisfies Prisma.EnumEnrollmentApplicationStatusFilter["in"];

export function classroomLabel(department: {
  classRoom: { name: string | null } | null;
  departmentName: string | null;
} | null | undefined) {
  return [department?.classRoom?.name, department?.departmentName]
    .filter(Boolean)
    .join(" ");
}
