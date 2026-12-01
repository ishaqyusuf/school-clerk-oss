import type { TRPCContext } from "@api/trpc/init";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { getTeacherAcademicAccess } from "../../lib/teacher-authorization";
import { getCurrentUserContext } from "../../lib/notifications";

export const getClassroomReportSheetSchema = z.object({
  departmentId: z.string(),
  sessionTermId: z.string(),
});
export type GetClassroomReportSheetSchema = z.infer<
  typeof getClassroomReportSheetSchema
>;

export async function getClassroomReportSheet(
  ctx: TRPCContext,
  query: GetClassroomReportSheetSchema
) {
  const sheets = await getClassroomReportSheets(ctx, [query.departmentId], query.sessionTermId);
  return sheets[0]!;
}

// Called only behind the report module guard. Read the complete authorized
// rosters so student ranks are calculated against their whole department.
export async function getClassroomReportSheets(
  ctx: TRPCContext,
  departmentIds: string[],
  sessionTermId: string,
) {
  const schoolId = ctx.profile.schoolId;
  if (!schoolId) throw new TRPCError({ code: "UNAUTHORIZED", message: "School context is required." });
  const actor = ctx.currentUser ?? (await getCurrentUserContext(ctx)).user;
  const term = await ctx.db.sessionTerm.findFirst({
    where: { id: sessionTermId, schoolId, deletedAt: null },
    select: { sessionId: true },
  });
  if (!term) throw new TRPCError({ code: "NOT_FOUND", message: "Report term not found." });
  const teacherAccess = await getTeacherAcademicAccess({
    ...ctx, profile: { ...ctx.profile, termId: sessionTermId, sessionId: term.sessionId ?? undefined },
  }, sessionTermId, actor);
  if (teacherAccess) {
    const allowed = new Set(teacherAccess.classRoomDepartmentIds);
    if (departmentIds.some((id) => !allowed.has(id))) {
      throw new TRPCError({ code: "FORBIDDEN", message: "This classroom is not assigned to your teacher profile." });
    }
  }
  const departments = await ctx.db.classRoomDepartment.findMany({
    where: { id: { in: departmentIds }, schoolProfileId: schoolId, deletedAt: null },
    select: {
      id: true,
      departmentName: true,
      subjects: {
        where: {
          deletedAt: null,
          sessionTermId,
          ...(teacherAccess
            ? {
                id: {
                  in: teacherAccess.departmentSubjectIds,
                },
              }
            : {}),
        },
        select: {
          id: true,
          assessments: {
            where: {
              deletedAt: null,
              isGroup: false,
            },
            orderBy: [
              {
                index: "asc",
              },
              {
                id: "asc",
              },
            ],
            select: {
              id: true,
              title: true,
              parentAssessment: {
                select: {
                  id: true,
                  title: true,
                  index: true,
                  printMode: true,
                },
              },
              percentageObtainable: true,
              obtainable: true,
              index: true,
              assessmentResults: {
                where: {
                  deletedAt: null,
                  studentTermForm: {
                    sessionTermId,
                  },
                },
                select: {
                  id: true,
                  obtained: true,
                  percentageScore: true,
                  studentTermFormId: true,
                  studentId: true,
                },
              },
            },
          },
          subject: {
            select: {
              title: true,
            },
          },
        },
      },
      studentTermForms: {
        orderBy: [
          {
            student: {
              gender: "asc",
            },
          },
          {
            student: {
              name: "asc",
            },
          },
        ],
        where: {
          sessionTermId,
          deletedAt: null,
          registrationReviewStatus: { not: "REJECTED" },
          student: {
            deletedAt: null,
            schoolProfileId: schoolId,
          },
          schoolProfileId: schoolId,
        },
        select: {
          id: true,
          registrationReviewStatus: true,
          classroomDepartmentId: true,
          student: {
            select: {
              id: true,
              gender: true,
              name: true,
              otherName: true,
              surname: true,
            },
          },
        },
      },
    },
  });

  const byId = new Map(departments.map(({ id, ...sheet }) => [id, sheet]));
  return departmentIds.map((id) => {
    const sheet = byId.get(id);
    if (!sheet) throw new TRPCError({ code: "NOT_FOUND", message: "Report classroom not found." });
    return sheet;
  });
}
