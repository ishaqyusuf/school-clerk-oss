import {
  getRecordingProgress,
  recordingProgressSchema,
} from "@api/db/queries/recording-progress";
import { withClassroomSubjects } from "@api/db/queries/recording-filter-options";
import {
  getClassroomReportSheet,
  getClassroomReportSheetSchema,
} from "@api/db/queries/report-sheet";
import {
  authenticatedProcedure,
  moduleProcedure,
  createTRPCRouter,
  publicProcedure,
} from "../init";
import { getClassrooms } from "@api/db/queries/classroom";

import {
  deleteAssessment,
  deleteAssessmentSchema,
  getAssessmentSuggestions,
  getAssessmentSuggestionsSchema,
  getSubjectAssessmentRecordings,
  getSubjectAssessmentRecordingsSchema,
  reorderAssessments,
  reorderAssessmentsSchema,
  saveAssessement,
  saveAssessementSchema,
  updateAssessmentScore,
  updateAssessmentScoreSchema,
} from "@api/db/queries/assessments";
import {
  approveAssessmentPublicLink,
  approveAssessmentPublicLinkSchema,
  createAssessmentPublicLink,
  createAssessmentPublicLinkSchema,
  getPublicAssessmentLink,
  getPublicAssessmentLinkSchema,
  listAssessmentPublicLinks,
  listAssessmentPublicLinksSchema,
  rejectAssessmentPublicLink,
  rejectAssessmentPublicLinkSchema,
  requestAssessmentPublicLink,
  requestAssessmentPublicLinkSchema,
  revokeAssessmentPublicLink,
  revokeAssessmentPublicLinkSchema,
  unlockPublicAssessmentLink,
  unlockPublicAssessmentLinkSchema,
  updatePublicAssessmentScore,
  updatePublicAssessmentScoreSchema,
} from "@api/db/queries/assessment-public-links";
import {
  applyAssessmentWorkbook,
  assessmentWorkbookApplySchema,
  assessmentWorkbookDownloadSchema,
  assessmentWorkbookUploadSchema,
  downloadAssessmentWorkbook,
  previewAssessmentWorkbook,
} from "@api/db/queries/assessment-workbooks";
import { getLatestReportPrintStatus } from "@api/db/queries/report-print-history";
import { classroomDisplayName } from "@school-clerk/utils";
import {
  classroomDepartmentListOrderBy,
  resolveStaffAcademicAccess,
  resolveStaffTermProfileAccess,
} from "@school-clerk/db";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

const recordingContextOptionsSchema = z
  .object({
    termId: z.string().optional().nullable(),
  })
  .optional();

function findCurrentDatedTerm<
  T extends {
    startDate: Date | null;
    endDate: Date | null;
  },
>(terms: T[], now = new Date()) {
  const startedTerms = terms.filter(
    (term) => term.startDate && term.startDate <= now,
  );
  const activeBoundedTerm = startedTerms
    .filter((term) => term.endDate && term.endDate >= now)
    .sort((a, b) => b.startDate!.getTime() - a.startDate!.getTime())[0];

  if (activeBoundedTerm) return activeBoundedTerm;

  return (
    startedTerms
      .filter((term) => !term.endDate)
      .sort((a, b) => b.startDate!.getTime() - a.startDate!.getTime())[0] ??
    null
  );
}

async function getReportTerms(ctx: Parameters<typeof getClassrooms>[0]) {
  if (!ctx.profile.sessionId) return [];

  const terms = await ctx.db.sessionTerm.findMany({
    where: {
      schoolId: ctx.profile.schoolId,
      sessionId: ctx.profile.sessionId,
      deletedAt: null,
      startDate: {
        not: null,
      },
    },
    select: {
      id: true,
      title: true,
      startDate: true,
      endDate: true,
      session: {
        select: {
          id: true,
          title: true,
        },
      },
    },
    orderBy: [
      {
        startDate: {
          sort: "desc",
          nulls: "last",
        },
      },
      {
        createdAt: "desc",
      },
    ],
  });

  return terms.map((term) => ({
    id: term.id,
    title: term.title,
    sessionId: term.session?.id ?? null,
    sessionTitle: term.session?.title ?? null,
    label: [term.session?.title, term.title].filter(Boolean).join(" • "),
    startDate: term.startDate,
    endDate: term.endDate,
  }));
}

const assessmentProcedure = moduleProcedure(["ASSESSMENT_AND_EXAMS"]);
const reportProcedure = moduleProcedure(["RESULTS_AND_REPORTS"]);

export const assessmentRouter = createTRPCRouter({
  downloadAssessmentWorkbook: assessmentProcedure
    .input(assessmentWorkbookDownloadSchema)
    .mutation(({ ctx, input }) => downloadAssessmentWorkbook(ctx, input)),
  previewAssessmentWorkbook: assessmentProcedure
    .input(assessmentWorkbookUploadSchema)
    .mutation(({ ctx, input }) => previewAssessmentWorkbook(ctx, input)),
  applyAssessmentWorkbook: assessmentProcedure
    .input(assessmentWorkbookApplySchema)
    .mutation(({ ctx, input }) => applyAssessmentWorkbook(ctx, input)),
  listPublicAssessmentLinks: assessmentProcedure
    .input(listAssessmentPublicLinksSchema)
    .query(async ({ ctx, input }) => {
      return listAssessmentPublicLinks(ctx, input);
    }),
  createPublicAssessmentLink: assessmentProcedure
    .input(createAssessmentPublicLinkSchema)
    .mutation(async ({ ctx, input }) => {
      return createAssessmentPublicLink(ctx, input);
    }),
  requestPublicAssessmentLink: assessmentProcedure
    .input(requestAssessmentPublicLinkSchema)
    .mutation(async ({ ctx, input }) => {
      return requestAssessmentPublicLink(ctx, input);
    }),
  approvePublicAssessmentLink: assessmentProcedure
    .input(approveAssessmentPublicLinkSchema)
    .mutation(async ({ ctx, input }) => {
      return approveAssessmentPublicLink(ctx, input);
    }),
  rejectPublicAssessmentLink: authenticatedProcedure
    .input(rejectAssessmentPublicLinkSchema)
    .mutation(async ({ ctx, input }) => {
      return rejectAssessmentPublicLink(ctx, input);
    }),
  revokePublicAssessmentLink: authenticatedProcedure
    .input(revokeAssessmentPublicLinkSchema)
    .mutation(async ({ ctx, input }) => {
      return revokeAssessmentPublicLink(ctx, input);
    }),
  getPublicAssessmentLink: publicProcedure
    .input(getPublicAssessmentLinkSchema)
    .query(async ({ ctx, input }) => {
      return getPublicAssessmentLink(ctx, input);
    }),
  unlockPublicAssessmentLink: publicProcedure
    .input(unlockPublicAssessmentLinkSchema)
    .mutation(async ({ ctx, input }) => {
      return unlockPublicAssessmentLink(ctx, input);
    }),
  updatePublicAssessmentScore: publicProcedure
    .input(updatePublicAssessmentScoreSchema)
    .mutation(async ({ ctx, input }) => {
      return updatePublicAssessmentScore(ctx, input);
    }),
  getRecordingContextOptions: assessmentProcedure
    .input(recordingContextOptionsSchema)
    .query(async ({ ctx, input }) => {
      const currentUser = ctx.currentUser;

      if (currentUser.role !== "Teacher") {
        const terms = await getReportTerms(ctx);
        const currentDatedTerm = findCurrentDatedTerm(terms);
        const defaultTermId =
          (input?.termId && terms.some((term) => term.id === input.termId)
            ? input.termId
            : null) ??
          (terms.some((term) => term.id === ctx.profile.termId)
            ? ctx.profile.termId
            : null) ??
          currentDatedTerm?.id ??
          null;
        const classrooms = defaultTermId
          ? await getClassrooms(ctx, { sessionTermId: defaultTermId })
          : { data: [] };

        return {
          scoped: false,
          terms,
          classrooms: await withClassroomSubjects(
            ctx,
            defaultTermId,
            classrooms.data,
            null,
          ),
          defaultTermId,
          defaultDepartmentId: classrooms.data[0]?.id ?? null,
        };
      }

      if (!ctx.profile.schoolId || !currentUser.email) {
        return {
          scoped: true,
          terms: [],
          classrooms: [],
          defaultTermId: null,
          defaultDepartmentId: null,
        };
      }

      const staffProfile = await ctx.db.staffProfile.findFirst({
        where: {
          deletedAt: null,
          schoolProfileId: ctx.profile.schoolId,
          email: {
            equals: currentUser.email,
            mode: "insensitive",
          },
        },
        select: {
          id: true,
        },
      });

      if (!staffProfile) {
        return {
          scoped: true,
          terms: [],
          classrooms: [],
          defaultTermId: null,
          defaultDepartmentId: null,
        };
      }

      const termProfiles = await ctx.db.staffTermProfile.findMany({
        where: {
          deletedAt: null,
          staffProfileId: staffProfile.id,
          sessionTerm: {
            deletedAt: null,
            schoolId: ctx.profile.schoolId,
          },
        },
        select: {
          id: true,
          schoolSessionId: true,
          sessionTerm: {
            select: {
              id: true,
              title: true,
              startDate: true,
              endDate: true,
              session: {
                select: {
                  id: true,
                  title: true,
                },
              },
            },
          },
        },
      });

      const terms = termProfiles
        .map((profile) => profile.sessionTerm)
        .filter(Boolean)
        .sort((a, b) => {
          const aStart = a.startDate?.getTime() ?? 0;
          const bStart = b.startDate?.getTime() ?? 0;
          return bStart - aStart;
        })
        .map((term) => ({
          id: term.id,
          title: term.title,
          sessionId: term.session?.id ?? null,
          sessionTitle: term.session?.title ?? null,
          label: [term.session?.title, term.title].filter(Boolean).join(" • "),
          startDate: term.startDate,
          endDate: term.endDate,
        }));

      const requested = terms.find((term) => term.id === input?.termId);
      const preferred = requested ?? terms.find((term) => term.id === ctx.profile.termId);
      let chosen = preferred ?? findCurrentDatedTerm(terms);
      if (chosen && !preferred && terms.length > 1) {
        const validProfiles = termProfiles.filter((profile) =>
          profile.sessionTerm.session?.id === profile.schoolSessionId,
        );
        const accessByProfile = await resolveStaffTermProfileAccess(
          ctx.db, ctx.profile.schoolId, validProfiles.map((profile) => profile.id),
        );
        const assignedTerms = new Set(validProfiles
          .filter((profile) => accessByProfile.has(profile.id))
          .map((profile) => profile.sessionTerm.id));
        if (!assignedTerms.has(chosen.id)) {
          chosen = terms.find((term) => assignedTerms.has(term.id)) ?? chosen;
        }
      }
      const defaultTermId = chosen?.id ?? null;
      const access = chosen?.sessionId ? await resolveStaffAcademicAccess({
        db: ctx.db,
        staffProfileId: staffProfile.id,
        schoolProfileId: ctx.profile.schoolId,
        schoolSessionId: chosen.sessionId,
        sessionTermId: chosen.id,
      }) : { classRoomDepartmentIds: [], departmentSubjectIds: [] };
      const effectiveClassroomIds = access.classRoomDepartmentIds;
      const effectiveClassrooms = effectiveClassroomIds.length
        ? await ctx.db.classRoomDepartment.findMany({
            where: {
              id: {
                in: effectiveClassroomIds,
              },
              deletedAt: null,
              schoolProfileId: ctx.profile.schoolId,
              classRoom: {
                deletedAt: null,
              },
            },
            select: {
              id: true,
              departmentName: true,
              departmentLevel: true,
              classRoom: {
                select: {
                  id: true,
                  name: true,
                  classLevel: true,
                },
              },
            },
            orderBy: classroomDepartmentListOrderBy,
          })
        : [];
      const effectiveClassroomById = new Map(
        effectiveClassrooms.map((classroom) => [classroom.id, classroom]),
      );

      const classrooms = effectiveClassroomIds.flatMap((id) => {
        const department = effectiveClassroomById.get(id);
        return department ? [{
          ...department,
          displayName: classroomDisplayName({
            className: department.classRoom?.name,
            departmentName: department.departmentName,
          }),
        }] : [];
      });

      return {
        scoped: true,
        terms,
        classrooms: await withClassroomSubjects(
          ctx,
          defaultTermId,
          classrooms,
          access.departmentSubjectIds,
        ),
        defaultTermId,
        defaultDepartmentId: classrooms[0]?.id ?? null,
      };
    }),
  /** Score-entry progress per classroom, cached apart from the filter options. */
  getRecordingProgress: assessmentProcedure
    .input(recordingProgressSchema)
    .query(async ({ ctx, input }) => {
      return getRecordingProgress(ctx, input);
    }),
  saveAssessement: assessmentProcedure
    .input(saveAssessementSchema)
    .mutation(async (props) => {
      return saveAssessement(props.ctx, props.input);
    }),
  deleteAssessment: assessmentProcedure
    .input(deleteAssessmentSchema)
    .mutation(async (props) => {
      return deleteAssessment(props.ctx, props.input);
    }),
  reorderAssessments: assessmentProcedure
    .input(reorderAssessmentsSchema)
    .mutation(async (props) => {
      return reorderAssessments(props.ctx, props.input);
    }),
  getAssessmentSuggestions: assessmentProcedure
    .input(getAssessmentSuggestionsSchema)
    .query(async (props) => {
      return getAssessmentSuggestions(props.ctx, props.input);
    }),
  getSubjectAssessmentRecordings: assessmentProcedure
    .input(getSubjectAssessmentRecordingsSchema)
    .query(async (props) => {
      return getSubjectAssessmentRecordings(props.ctx, props.input);
    }),
  updateAssessmentScore: assessmentProcedure
    .input(updateAssessmentScoreSchema)
    .mutation(async (props) => {
      return updateAssessmentScore(props.ctx, props.input);
    }),
  getClassroomReportSheet: reportProcedure
    .input(getClassroomReportSheetSchema)
    .query(async (props) => {
      return getClassroomReportSheet(props.ctx, props.input);
    }),
  savePrintLog: reportProcedure
    .input(
      z.object({
        termFormIds: z.array(z.string().min(1)).min(1),
        termId: z.string().min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const schoolProfileId = ctx.profile.schoolId;
      if (!schoolProfileId) {
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "An active school is required to record report printing.",
        });
      }

      const termFormIds = [...new Set(input.termFormIds)];
      const termForms = await ctx.db.studentTermForm.findMany({
        where: {
          id: { in: termFormIds },
          schoolProfileId,
          sessionTermId: input.termId,
          deletedAt: null,
          registrationReviewStatus: { not: "REJECTED" },
        },
        select: {
          id: true,
          classroomDepartmentId: true,
        },
      });

      if (termForms.length !== termFormIds.length) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "One or more selected students do not belong to this school and term.",
        });
      }

      return ctx.db.reportPrintLog.create({
        data: {
          schoolProfileId,
          termId: input.termId,
          termFormIds,
          departmentIds: [
            ...new Set(
              termForms
                .map((termForm) => termForm.classroomDepartmentId)
                .filter((departmentId): departmentId is string =>
                  Boolean(departmentId),
                ),
            ),
          ],
        },
      });
    }),
  getPrintStatus: reportProcedure
    .input(
      z.object({
        termFormIds: z.array(z.string().min(1)).max(500),
        termId: z.string().min(1),
      }),
    )
    .query(async ({ ctx, input }) => {
      const schoolProfileId = ctx.profile.schoolId;
      if (!schoolProfileId) {
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "An active school is required to view report print status.",
        });
      }
      if (input.termFormIds.length === 0) {
        return {};
      }

      const termFormIds = [...new Set(input.termFormIds)];
      const logs = await ctx.db.reportPrintLog.findMany({
        where: {
          schoolProfileId,
          termId: input.termId,
          termFormIds: { hasSome: termFormIds },
        },
        select: {
          printedAt: true,
          termFormIds: true,
        },
        orderBy: { printedAt: "desc" },
      });

      return getLatestReportPrintStatus({
        logs,
        requestedTermFormIds: termFormIds,
      });
    }),
  getPrintLogs: reportProcedure
    .input(z.object({ termId: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      const schoolProfileId = ctx.profile.schoolId;
      if (!schoolProfileId) {
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "An active school is required to view report print history.",
        });
      }

      return ctx.db.reportPrintLog.findMany({
        where: {
          schoolProfileId,
          termId: input.termId ?? ctx.profile.termId ?? undefined,
        },
        orderBy: { printedAt: "desc" },
        take: 50,
      });
    }),
});
