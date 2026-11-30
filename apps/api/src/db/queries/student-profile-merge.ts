import type { TRPCContext } from "@api/trpc/init";
import {
	type StudentNameFormat,
	formatStudentName,
} from "@school-clerk/utils/student-name";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { candidateScore } from "./payment-import";
import { mergeNotificationContacts } from "./student-duplicates";

/**
 * School-wide merge of duplicate student profiles. Unlike the class
 * duplicates merge, the records do not need to share a term or class: one
 * copy may have no term sheet at all. Every history row moves to the primary
 * profile in one transaction. When copies share a term, the reviewer picks
 * the sheet to keep: charges move to it, while results and attendance stay
 * with the removed sheet as an archive, because they belong to that sheet's
 * class assessments and registers.
 */

const recordId = z.string().trim().min(1).max(128);

export const studentMergeCandidatesSchema = z.object({
	studentId: recordId,
	query: z.string().trim().max(200).optional(),
});

export const studentProfileMergeSchema = z.object({
	primaryStudentId: recordId,
	duplicateStudentIds: z.array(recordId).min(1).max(10),
	/** Term id → the term sheet to keep when several copies share that term. */
	keepTermForms: z.record(recordId, recordId).optional().default({}),
	/** The reviewer accepted archiving results and attendance on removed sheets. */
	acceptArchive: z.boolean().optional().default(false),
});
export type StudentProfileMergeInput = z.input<
	typeof studentProfileMergeSchema
>;

const managementRoles = new Set(["ADMIN", "Admin", "Registrar", "REGISTRAR"]);

function requireMergeAccess(ctx: TRPCContext) {
	const schoolProfileId = ctx.profile.schoolId;
	if (!schoolProfileId)
		throw new TRPCError({
			code: "UNAUTHORIZED",
			message: "Active school context is required.",
		});
	const role = ctx.currentUser?.role;
	if (!role || !managementRoles.has(role))
		throw new TRPCError({
			code: "FORBIDDEN",
			message: "Only an admin or registrar can merge student records.",
		});
	return { schoolProfileId };
}

/** "Class department", without repeating a department named like its class. */
export function classLabel(...parts: Array<string | null | undefined>) {
	const unique = [
		...new Set(parts.map((part) => part?.trim()).filter(Boolean)),
	] as string[];
	return unique.join(" ") || null;
}

type Db = TRPCContext["db"];
type Transaction = Parameters<Parameters<Db["$transaction"]>[0]>[0];
type Reader = Pick<Db, "students" | "studentWithdrawal">;

const termFormSelect = {
	id: true,
	sessionTermId: true,
	studentSessionFormId: true,
	classroomDepartmentId: true,
	_count: {
		select: {
			assessmentRecords: { where: { deletedAt: null } },
			attendanceList: { where: { deletedAt: null } },
			financeCharges: { where: { deletedAt: null } },
		},
	},
	sessionTerm: {
		select: { title: true, session: { select: { title: true } } },
	},
	classroomDepartment: {
		select: { departmentName: true, classRoom: { select: { name: true } } },
	},
} as const;

async function loadProfiles(
	db: Reader,
	ctx: TRPCContext,
	schoolProfileId: string,
	ids: string[],
) {
	const students = await db.students.findMany({
		where: { id: { in: ids }, schoolProfileId, deletedAt: null },
		select: {
			id: true,
			name: true,
			surname: true,
			otherName: true,
			gender: true,
			createdAt: true,
			termForms: {
				where: { deletedAt: null },
				select: termFormSelect,
				orderBy: { createdAt: "asc" },
			},
			sessionForms: {
				where: { deletedAt: null },
				select: { id: true, schoolSessionId: true },
			},
			_count: {
				select: {
					financePayments: { where: { deletedAt: null } },
					financeCharges: { where: { deletedAt: null } },
					assessmentRecords: { where: { deletedAt: null } },
					guardians: { where: { deletedAt: null } },
					withdrawals: true,
				},
			},
		},
	});
	return students.map((student) => {
		const terms = student.termForms.map((form) => ({
			termFormId: form.id,
			sessionTermId: form.sessionTermId,
			classroomDepartmentId: form.classroomDepartmentId,
			results: form._count.assessmentRecords,
			attendance: form._count.attendanceList,
			charges: form._count.financeCharges,
			term: [form.sessionTerm?.session?.title, form.sessionTerm?.title]
				.filter(Boolean)
				.join(" · "),
			classroom: classLabel(
				form.classroomDepartment?.classRoom?.name,
				form.classroomDepartment?.departmentName,
			),
		}));
		const current = terms.find(
			(term) => term.sessionTermId === ctx.profile.termId,
		);
		const counts = {
			terms: terms.length,
			payments: student._count.financePayments,
			charges: student._count.financeCharges,
			results: student._count.assessmentRecords,
			guardians: student._count.guardians,
			withdrawals: student._count.withdrawals,
		};
		return {
			id: student.id,
			name: formatStudentName(
				student,
				ctx.profile.studentNameFormat as StudentNameFormat,
			),
			gender: student.gender,
			createdAt: student.createdAt,
			currentClass: current?.classroom ?? null,
			terms,
			sessionForms: student.sessionForms,
			counts,
			historyScore:
				counts.terms * 10 +
				counts.payments * 8 +
				counts.charges * 6 +
				counts.results * 4 +
				counts.guardians * 3,
		};
	});
}

type Profile = Awaited<ReturnType<typeof loadProfiles>>[number];

/** Terms where more than one copy has a sheet, with the reviewer's choice. */
function sharedTerms(profiles: Profile[], keep: Record<string, string>) {
	const byTerm = new Map<
		string,
		Array<Profile["terms"][number] & { studentId: string; studentName: string }>
	>();
	for (const profile of profiles)
		for (const term of profile.terms) {
			if (!term.sessionTermId) continue;
			byTerm.set(term.sessionTermId, [
				...(byTerm.get(term.sessionTermId) ?? []),
				{ ...term, studentId: profile.id, studentName: profile.name },
			]);
		}
	return [...byTerm]
		.filter(
			([, sheets]) => new Set(sheets.map((sheet) => sheet.studentId)).size > 1,
		)
		.map(([sessionTermId, sheets]) => {
			const chosen = keep[sessionTermId];
			const kept = sheets.find((sheet) => sheet.termFormId === chosen) ?? null;
			return {
				sessionTermId,
				term: sheets[0]?.term ?? "",
				sheets,
				keepTermFormId: kept?.termFormId ?? null,
				keptClassroomDepartmentId: kept?.classroomDepartmentId ?? null,
				removed: kept
					? sheets.filter((sheet) => sheet.termFormId !== kept.termFormId)
					: [],
			};
		});
}

function mergeConflicts(
	profiles: Profile[],
	shared: ReturnType<typeof sharedTerms>,
	acceptArchive: boolean,
) {
	const conflicts: string[] = [];
	for (const term of shared) {
		if (!term.keepTermFormId) {
			conflicts.push(`Choose which sheet to keep for ${term.term}.`);
			continue;
		}
		if (term.sheets.filter((sheet) => sheet.charges > 0).length > 1)
			conflicts.push(
				`More than one sheet in ${term.term} has charges. Cancel the duplicate charges in Finance first, so the student is not billed twice.`,
			);
	}
	const archived = shared.flatMap((term) => term.removed);
	if (
		!acceptArchive &&
		archived.some((sheet) => sheet.results > 0 || sheet.attendance > 0)
	)
		conflicts.push(
			"Confirm that results and attendance on the removed sheets will be archived.",
		);
	if (profiles.filter((profile) => profile.counts.withdrawals > 0).length > 1)
		conflicts.push(
			"More than one copy has a withdrawal record. Review the withdrawals first.",
		);
	return conflicts;
}

/** Students in this school whose names resemble the given student. */
export async function findStudentMergeCandidates(
	ctx: TRPCContext,
	input: z.infer<typeof studentMergeCandidatesSchema>,
) {
	const { schoolProfileId } = requireMergeAccess(ctx);
	const nameFormat = ctx.profile.studentNameFormat as StudentNameFormat;
	const directory = await ctx.db.students.findMany({
		where: { schoolProfileId, deletedAt: null },
		select: { id: true, name: true, surname: true, otherName: true },
	});
	const target = directory.find((student) => student.id === input.studentId);
	if (!target)
		throw new TRPCError({ code: "NOT_FOUND", message: "Student not found." });
	const source = input.query || formatStudentName(target, nameFormat);
	const ranked = directory
		.map((student) => ({
			id: student.id,
			score:
				student.id === target.id
					? 101
					: candidateScore(source, formatStudentName(student, nameFormat)),
		}))
		.filter((student) => student.score >= 70)
		.sort((left, right) => right.score - left.score)
		.slice(0, 8);
	const profiles = await loadProfiles(
		ctx.db,
		ctx,
		schoolProfileId,
		ranked.map((student) => student.id),
	);
	const scores = new Map(ranked.map((student) => [student.id, student.score]));
	return {
		studentId: target.id,
		candidates: profiles
			.map(({ sessionForms: _forms, ...profile }) => ({
				...profile,
				score: Math.min(100, scores.get(profile.id) ?? 0),
			}))
			.sort(
				(left, right) =>
					Number(right.id === target.id) - Number(left.id === target.id) ||
					right.score - left.score,
			),
	};
}

export async function previewStudentProfileMerge(
	ctx: TRPCContext,
	input: StudentProfileMergeInput,
	db: Reader = ctx.db,
) {
	const { schoolProfileId } = requireMergeAccess(ctx);
	const ids = [
		...new Set([input.primaryStudentId, ...input.duplicateStudentIds]),
	];
	if (ids.length < 2)
		throw new TRPCError({
			code: "BAD_REQUEST",
			message:
				"Choose at least one duplicate to merge into the primary record.",
		});
	const profiles = await loadProfiles(db, ctx, schoolProfileId, ids);
	if (profiles.length !== ids.length)
		throw new TRPCError({
			code: "CONFLICT",
			message:
				"One of these students was changed or removed. Refresh and try again.",
		});
	const shared = sharedTerms(profiles, input.keepTermForms ?? {});
	const conflicts = mergeConflicts(
		profiles,
		shared,
		Boolean(input.acceptArchive),
	);
	const archived = shared.flatMap((term) => term.removed);
	const duplicates = profiles.filter(
		(profile) => profile.id !== input.primaryStudentId,
	);
	return {
		primary: profiles.find((profile) => profile.id === input.primaryStudentId),
		duplicates,
		moves: {
			terms: duplicates.reduce((sum, p) => sum + p.counts.terms, 0),
			payments: duplicates.reduce((sum, p) => sum + p.counts.payments, 0),
			charges: duplicates.reduce((sum, p) => sum + p.counts.charges, 0),
			results: duplicates.reduce((sum, p) => sum + p.counts.results, 0),
			guardians: duplicates.reduce((sum, p) => sum + p.counts.guardians, 0),
		},
		sharedTerms: shared,
		archive: {
			sheets: archived.length,
			results: archived.reduce((sum, sheet) => sum + sheet.results, 0),
			attendance: archived.reduce((sum, sheet) => sum + sheet.attendance, 0),
			chargesMoved: archived.reduce((sum, sheet) => sum + sheet.charges, 0),
		},
		conflicts,
		canMerge: conflicts.length === 0,
		profiles,
	};
}

export async function mergeStudentProfiles(
	ctx: TRPCContext,
	input: StudentProfileMergeInput,
) {
	const { schoolProfileId } = requireMergeAccess(ctx);
	const ids = [
		...new Set([input.primaryStudentId, ...input.duplicateStudentIds]),
	];
	const duplicateIds = ids.filter((id) => id !== input.primaryStudentId);
	return ctx.db.$transaction(
		async (tx: Transaction) => {
			// Lock every profile so a concurrent edit or second merge waits.
			await tx.$queryRaw`SELECT "id" FROM "Students" WHERE "id" = ANY(${ids}) AND "schoolProfileId" = ${schoolProfileId} FOR UPDATE`;
			const preview = await previewStudentProfileMerge(ctx, input, tx);
			if (!preview.canMerge || !preview.primary)
				throw new TRPCError({
					code: "CONFLICT",
					message: preview.conflicts[0] ?? "These records need review first.",
				});
			const primary = preview.primary;
			const deletedAt = new Date();

			// Shared terms: keep the chosen sheet, move its charges and links
			// over, and archive the other sheets with their results and attendance.
			for (const term of preview.sharedTerms) {
				const kept = term.keepTermFormId;
				const removed = term.removed.map((sheet) => sheet.termFormId);
				if (!kept || !removed.length) continue;
				await tx.financeCharge.updateMany({
					where: {
						studentTermFormId: { in: removed },
						schoolProfileId,
						deletedAt: null,
					},
					data: {
						studentTermFormId: kept,
						classroomDepartmentId: term.keptClassroomDepartmentId,
					},
				});
				await tx.financePaymentImportJobRow.updateMany({
					where: { studentTermFormId: { in: removed } },
					data: { studentTermFormId: kept },
				});
				await tx.enrollmentApplication.updateMany({
					where: { acceptedTermFormId: { in: removed }, schoolProfileId },
					data: { acceptedTermFormId: kept },
				});
				await tx.studentTermForm.updateMany({
					where: { id: { in: removed }, schoolProfileId },
					data: { deletedAt },
				});
			}

			// One session form per student and session: reuse the primary's and
			// re-point the duplicate's term sheets to it.
			const primarySessions = new Map(
				primary.sessionForms.map((form) => [form.schoolSessionId, form.id]),
			);
			const retiredSessionForms: string[] = [];
			for (const duplicate of preview.duplicates)
				for (const form of duplicate.sessionForms) {
					const target = primarySessions.get(form.schoolSessionId);
					if (target) {
						await tx.studentTermForm.updateMany({
							where: { studentSessionFormId: form.id, deletedAt: null },
							data: { studentSessionFormId: target },
						});
						retiredSessionForms.push(form.id);
					} else {
						await tx.studentSessionForm.update({
							where: { id: form.id },
							data: { studentId: primary.id },
						});
						primarySessions.set(form.schoolSessionId, form.id);
					}
				}
			if (retiredSessionForms.length)
				await tx.studentSessionForm.updateMany({
					where: { id: { in: retiredSessionForms } },
					data: { deletedAt },
				});

			const moved = { studentId: primary.id };
			const where = { studentId: { in: duplicateIds } };
			await tx.studentTermForm.updateMany({ where, data: moved });
			await tx.studentAssessmentRecord.updateMany({ where, data: moved });
			await tx.studentAssessmentRecordHistory.updateMany({
				where,
				data: moved,
			});
			await tx.financeCharge.updateMany({
				where: { ...where, schoolProfileId },
				data: moved,
			});
			await tx.financePayment.updateMany({
				where: { ...where, schoolProfileId },
				data: moved,
			});
			await tx.studentGuardians.updateMany({ where, data: moved });
			await tx.studentWithdrawal.updateMany({
				where: { ...where, schoolProfileId },
				data: moved,
			});
			await tx.studentImportJobRow.updateMany({ where, data: moved });
			await tx.enrollmentApplication.updateMany({
				where: { acceptedStudentId: { in: duplicateIds }, schoolProfileId },
				data: { acceptedStudentId: primary.id },
			});
			await mergeNotificationContacts(tx, {
				schoolProfileId,
				survivorStudentId: primary.id,
				duplicateStudentIds: duplicateIds,
				deletedAt,
			});
			// Names may be identical, and (name, school, deletedAt) is unique, so
			// each retired copy gets its own second.
			for (const [index, id] of duplicateIds.entries())
				await tx.students.update({
					where: { id },
					data: { deletedAt: new Date(deletedAt.getTime() + index * 1_000) },
				});

			await tx.activity.create({
				data: {
					schoolProfileId,
					userId: ctx.currentUser?.id ?? "system",
					author: ctx.currentUser?.name ?? "System",
					source: "user",
					type: "student_profiles_merged",
					title: "Student records merged",
					description: `${preview.duplicates.map((duplicate) => duplicate.name).join(", ")} merged into ${primary.name}.`,
					meta: {
						primaryStudentId: primary.id,
						primaryName: primary.name,
						mergedStudents: preview.duplicates.map((duplicate) => ({
							id: duplicate.id,
							name: duplicate.name,
						})),
						moves: preview.moves,
						archive: preview.archive,
						keptTermForms: preview.sharedTerms.map((term) => ({
							sessionTermId: term.sessionTermId,
							kept: term.keepTermFormId,
							archived: term.removed.map((sheet) => sheet.termFormId),
						})),
					},
					subjectType: "student",
					subjectId: primary.id,
				},
			});

			return {
				success: true,
				primaryStudentId: primary.id,
				mergedStudentIds: duplicateIds,
				moves: preview.moves,
				archive: preview.archive,
			};
		},
		{ isolationLevel: "Serializable", maxWait: 10_000, timeout: 60_000 },
	);
}
