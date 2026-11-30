import {
	type AttendanceDraftCard,
	type AttendanceDraftSubmission,
	assistantToolInfo,
	attendanceDraftCard,
	attendanceDraftInput,
	type attendanceDraftSubmission,
	countAttendanceStatuses,
	recordedAttendanceStatus,
} from "@school-clerk/ai/contracts";
import {
	type DatabaseTransaction,
	Prisma,
	completeAssistantMutation,
	getActiveAttendanceRoster,
} from "@school-clerk/db";
import {
	hasAssistantConversationAccess,
	jsonValue,
	requestFingerprint,
} from "@school-clerk/db/assistant";
import { classroomDisplayName } from "@school-clerk/utils";
import { normalizeAttendanceStatus } from "@school-clerk/utils/attendance";
import { formatStudentName } from "@school-clerk/utils/student-name";
import { TRPCError } from "@trpc/server";
import { type ToolSet, tool } from "ai";
import type { z } from "zod";
import { getTeacherAcademicAccess } from "../lib/teacher-authorization";
import type { TRPCContext } from "../trpc/init";
import { attendanceRouter } from "../trpc/routers/attendance.routes";
import { type AssistantActor, resolveAssistantActor } from "./actor";

export const attendanceDraftToolName = "prepareClassAttendance";
const draftRevision = "dashboard-attendance-draft-v1";
const attendanceTitle = "Daily attendance";
const candidateLimit = 12;

type Named = { id: string; name: string };
type Classroom = Named & { tokens: string[]; parts: string[] };

/** Lower-case, accent-free word tokens; Arabic hamza, alef and taa marbuta forms are folded. */
export function nameTokens(value: string | null | undefined) {
	return (value ?? "")
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.replace(/[\u0622\u0623\u0625\u0671]/g, "\u0627")
		.replace(/\u0629/g, "\u0647")
		.replace(/\u0649/g, "\u064A")
		.replace(/\u0640/g, "")
		.toLocaleLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean);
}

/** Roster students a spoken name could mean. Whole-word matches win over prefixes. */
export function matchRosterName<T extends Named>(
	name: string,
	roster: readonly T[],
) {
	const wanted = nameTokens(name);
	if (!wanted.length) return [];
	const tokenized = roster.map((student) => ({
		student,
		tokens: nameTokens(student.name),
	}));
	const exact = tokenized.filter(({ tokens }) =>
		wanted.every((word) => tokens.includes(word)),
	);
	const found = exact.length
		? exact
		: tokenized.filter(({ tokens }) =>
				wanted.every(
					(word) =>
						word.length >= 3 && tokens.some((token) => token.startsWith(word)),
				),
			);
	return found.slice(0, candidateLimit).map(({ student }) => student);
}

/** Classrooms a spoken class name could mean: exact display names first, then word matches. */
export function matchClassroom<T extends Classroom>(
	name: string,
	classrooms: readonly T[],
) {
	const wanted = nameTokens(name);
	if (!wanted.length) return [];
	const key = wanted.join(" ");
	const exact = classrooms.filter((room) =>
		room.parts.some((part) => nameTokens(part).join(" ") === key),
	);
	if (exact.length) return exact;
	return classrooms.filter((room) =>
		wanted.every((word) => room.tokens.includes(word)),
	);
}

function lagosDay(daysAgo = 0, now = new Date()) {
	const today = new Intl.DateTimeFormat("en-CA", {
		timeZone: "Africa/Lagos",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(now);
	const date = new Date(`${today}T00:00:00.000Z`);
	date.setUTCDate(date.getUTCDate() - daysAgo);
	return { today, date: date.toISOString().slice(0, 10) };
}

function dateAt(day: string, hour = 0) {
	return new Date(`${day}T${String(hour).padStart(2, "0")}:00:00.000Z`);
}

/** Whole-class daily attendance already recorded for this classroom and day. */
async function findRecordedAttendance(
	db: Pick<DatabaseTransaction, "classRoomAttendance">,
	input: {
		schoolId: string;
		termId: string;
		departmentId: string;
		date: string;
	},
) {
	const record = await db.classRoomAttendance.findFirst({
		where: {
			schoolProfileId: input.schoolId,
			sessionTermId: input.termId,
			departmentId: input.departmentId,
			attendanceDate: dateAt(input.date),
			departmentSubjectId: null,
			deletedAt: null,
			AND: [
				{ OR: [{ scope: "GENERAL" }, { scope: null }] },
				{ OR: [{ periodLabel: null }, { periodLabel: "" }] },
			],
		},
		orderBy: { createdAt: "desc" },
		select: {
			id: true,
			revision: true,
			attendanceTitle: true,
			studentAttendanceList: {
				where: { deletedAt: null },
				select: { studentTermFormId: true, status: true, isPresent: true },
			},
		},
	});
	if (!record) return null;
	return {
		id: record.id,
		revision: record.revision,
		title: record.attendanceTitle,
		statuses: record.studentAttendanceList.flatMap((row) =>
			row.studentTermFormId
				? [
						{
							id: row.studentTermFormId,
							status: recordedAttendanceStatus.parse(
								normalizeAttendanceStatus(row.status, row.isPresent),
							),
						},
					]
				: [],
		),
	};
}

type Blocked = { blocked: true; message: string; classrooms?: string[] };

const draftDeps = {
	teacherAccess: getTeacherAcademicAccess,
	roster: getActiveAttendanceRoster,
	now: () => new Date(),
};

/** True when the operator's replace confirmation no longer matches what is recorded. */
export function replaceIsStale(
	live: { id: string; revision: number } | null,
	replace: AttendanceDraftSubmission["replace"],
) {
	return live
		? replace?.attendanceId !== live.id || replace?.revision !== live.revision
		: Boolean(replace);
}

export async function prepareAttendanceDraft(
	ctx: TRPCContext,
	actor: Pick<AssistantActor, "schoolId" | "sessionId" | "termId">,
	input: z.infer<typeof attendanceDraftInput>,
	deps: typeof draftDeps = draftDeps,
): Promise<Blocked | { card: AttendanceDraftCard }> {
	if (!actor.sessionId || !actor.termId)
		return {
			blocked: true,
			message: "Select an academic term before recording attendance.",
		};
	const now = deps.now();
	const { today, date } = input.date
		? { today: lagosDay(0, now).today, date: input.date }
		: lagosDay(input.daysAgo ?? 0, now);
	if (date > today)
		return {
			blocked: true,
			message: "Attendance can't be recorded for a future day.",
		};

	const [rows, teacher] = await Promise.all([
		ctx.db.classRoomDepartment.findMany({
			where: {
				schoolProfileId: actor.schoolId,
				deletedAt: null,
				classRoom: { schoolSessionId: actor.sessionId, deletedAt: null },
			},
			select: {
				id: true,
				departmentName: true,
				classRoom: { select: { name: true } },
			},
			take: 300,
		}),
		deps.teacherAccess(ctx, actor.termId),
	]);
	const classrooms: Classroom[] = rows.map((row) => {
		const name = classroomDisplayName({
			className: row.classRoom?.name,
			departmentName: row.departmentName,
		});
		const parts = [name, row.departmentName, row.classRoom?.name].filter(
			(part): part is string => Boolean(part),
		);
		return { id: row.id, name, parts, tokens: nameTokens(parts.join(" ")) };
	});
	// Teachers draft only for classes assigned to them; Admins see every class.
	const allowed = teacher
		? classrooms.filter((room) =>
				teacher.classRoomDepartmentIds.includes(room.id),
			)
		: classrooms;
	const names = (list: Classroom[]) =>
		list.slice(0, candidateLimit).map((room) => room.name);

	let classroom: Classroom | undefined;
	if (!input.classroom) {
		if (allowed.length !== 1)
			return {
				blocked: true,
				message: allowed.length
					? "Which class is this attendance for?"
					: "No classes are assigned to you this term.",
				classrooms: names(allowed),
			};
		classroom = allowed[0];
	} else {
		const matches = matchClassroom(input.classroom, allowed);
		if (!matches.length) {
			const elsewhere = teacher
				? matchClassroom(input.classroom, classrooms)
				: [];
			return elsewhere.length
				? {
						blocked: true,
						message: `${elsewhere[0]?.name ?? input.classroom} isn't one of your classes. Teachers can record attendance only for their assigned classes.`,
						classrooms: names(allowed),
					}
				: {
						blocked: true,
						message: `No class named ${input.classroom} was found this session.`,
						classrooms: names(allowed),
					};
		}
		if (matches.length > 1)
			return {
				blocked: true,
				message: `More than one class matches ${input.classroom}. Which one?`,
				classrooms: names(matches),
			};
		classroom = matches[0];
	}
	if (!classroom)
		return { blocked: true, message: "Which class is this attendance for?" };

	const [rosterRows, existing] = await Promise.all([
		deps.roster({
			activeTermId: actor.termId,
			at: dateAt(date, 12),
			db: ctx.db,
			departmentId: classroom.id,
			schoolProfileId: actor.schoolId,
		}),
		findRecordedAttendance(ctx.db, {
			schoolId: actor.schoolId,
			termId: actor.termId,
			departmentId: classroom.id,
			date,
		}),
	]);
	if (!rosterRows.length)
		return {
			blocked: true,
			message: `${classroom.name} has no students on its roster for ${date}.`,
		};
	const roster = rosterRows.map((row) => ({
		id: row.id,
		name: formatStudentName(row.student),
	}));
	const card = attendanceDraftCard.parse({
		action: "record_attendance",
		classroom: { id: classroom.id, name: classroom.name },
		date,
		title: existing?.title ?? attendanceTitle,
		roster,
		exceptions: input.exceptions.map((exception) => ({
			...exception,
			matches: matchRosterName(exception.name, roster),
		})),
		existing,
	});
	return { card };
}

export function buildAttendanceTools(
	ctx: TRPCContext,
	actor: AssistantActor,
	conversationId: string,
	runId: string,
	assertAccess: (name: string) => Promise<void>,
): ToolSet {
	const info = assistantToolInfo(attendanceDraftToolName);
	const sources = info ? [{ label: info.title, href: info.href }] : [];
	return {
		[attendanceDraftToolName]: tool({
			description:
				"Prepare class attendance for review, e.g. 'Primary 2 today: everyone present except Aisha and Musa; Bilal came late'. Everyone on the class roster starts present; pass only the absent or late students as exceptions. The operator resolves namesakes, compares with attendance already recorded that day, and saves it. This tool only prepares a draft; never say attendance was saved.",
			inputSchema: attendanceDraftInput,
			execute: async (input) => {
				await assertAccess(attendanceDraftToolName);
				const prepared = await prepareAttendanceDraft(ctx, actor, input);
				const base = {
					toolId: attendanceDraftToolName,
					toolVersion: 1,
					observedAt: new Date().toISOString(),
					sources,
					invalidationTags: [],
				};
				if ("blocked" in prepared)
					return { ...base, status: "denied", data: prepared };
				const { card } = prepared;
				const draftId = requestFingerprint({
					runId,
					name: attendanceDraftToolName,
					card,
				});
				const row = await ctx.db.assistantActionProposal.upsert({
					where: { id: draftId },
					update: {},
					create: {
						id: draftId,
						schoolProfileId: actor.schoolId,
						userId: actor.userId,
						conversationId,
						runId,
						toolName: attendanceDraftToolName,
						payload: jsonValue(card),
						summary: `${info?.title ?? "Record attendance"} · ${card.classroom.name}`,
						token: crypto.randomUUID(),
						revision: draftRevision,
						sessionId: actor.sessionId,
						termId: actor.termId,
						expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
					},
					select: { id: true, expiresAt: true },
				});
				const needsChoice = card.exceptions
					.filter((exception) => exception.matches.length !== 1)
					.map((exception) => exception.name);
				return {
					...base,
					status: "success",
					data: {
						attendance: card,
						draftId: row.id,
						expiresAt: row.expiresAt.toISOString(),
						rosterSize: card.roster.length,
						needsChoice,
						alreadyRecorded: Boolean(card.existing),
					},
				};
			},
		}),
	};
}

type AttendanceResult = {
	message: string;
	attendanceId: string;
	classroom: AttendanceDraftCard["classroom"];
	date: string;
	replaced: boolean;
	counts: Record<"PRESENT" | "ABSENT" | "LATE", number>;
};

/** Saves an operator-reviewed attendance draft through the attendance router and its guards. */
export async function completeAttendanceDraft(
	ctx: TRPCContext,
	input: z.infer<typeof attendanceDraftSubmission>,
) {
	const actor = await resolveAssistantActor(ctx);
	if (!actor.availableTools.includes(attendanceDraftToolName))
		throw new TRPCError({ code: "FORBIDDEN" });
	const owned = {
		id: input.draftId,
		schoolProfileId: actor.schoolId,
		userId: actor.userId,
		toolName: attendanceDraftToolName,
	};
	const draft = await ctx.db.assistantActionProposal.findFirst({
		where: owned,
		select: { conversationId: true },
	});
	if (
		!draft ||
		!(await hasAssistantConversationAccess(ctx.db, actor, draft.conversationId))
	)
		throw new TRPCError({ code: "NOT_FOUND" });

	return ctx.db.$transaction(
		async (tx) => {
			// Serialises approvals of one draft; the attendance write itself uses the router.
			await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "AssistantActionProposal"
			WHERE "id" = ${owned.id} AND "schoolProfileId" = ${owned.schoolProfileId}
				AND "userId" = ${owned.userId} FOR UPDATE`);
			const proposal = await tx.assistantActionProposal.findFirstOrThrow({
				where: owned,
			});
			const fresh = await resolveAssistantActor(ctx, false, tx);
			if (
				fresh.schoolId !== actor.schoolId ||
				fresh.userId !== actor.userId ||
				!fresh.availableTools.includes(attendanceDraftToolName)
			)
				throw new TRPCError({ code: "FORBIDDEN" });
			if (proposal.status === "completed")
				return proposal.result as AttendanceResult;
			if (
				proposal.status !== "pending" ||
				proposal.expiresAt <= new Date() ||
				proposal.sessionId !== fresh.sessionId ||
				proposal.termId !== fresh.termId ||
				!fresh.termId
			)
				throw new TRPCError({
					code: "CONFLICT",
					message:
						"The draft expired or belongs to another academic workspace.",
				});
			const card = attendanceDraftCard.parse(proposal.payload);
			const rosterIds = new Set(card.roster.map((student) => student.id));
			const submitted = new Set(input.statuses.map((row) => row.id));
			if (
				submitted.size !== input.statuses.length ||
				submitted.size !== rosterIds.size ||
				[...submitted].some((id) => !rosterIds.has(id))
			)
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Review every student on the class roster before saving.",
				});

			const live = await findRecordedAttendance(tx as DatabaseTransaction, {
				schoolId: actor.schoolId,
				termId: fresh.termId,
				departmentId: card.classroom.id,
				date: card.date,
			});
			if (replaceIsStale(live, input.replace))
				throw new TRPCError({
					code: "CONFLICT",
					message:
						"Attendance for this class and day changed since this review. Ask again to see the latest differences.",
				});

			const students = input.statuses.map((row) => ({
				studentTermFormId: row.id,
				status: row.status,
				comment: row.status === "PRESENT" ? null : row.comment || null,
			}));
			const write = {
				departmentId: card.classroom.id,
				attendanceTitle: live?.title ?? card.title,
				attendanceDate: card.date,
				scope: "GENERAL" as const,
				students,
			};
			// The router applies the role, teacher-class, roster, term and duplicate guards,
			// writes the revision history and records attendance_created/updated activity.
			const caller = attendanceRouter.createCaller(ctx);
			const saved = live
				? await caller.updateAttendanceSession({
						...write,
						attendanceId: live.id,
					})
				: await caller.takeAttendance({
						...write,
						idempotencyKey: `assistant-attendance:${proposal.id}`,
					});
			const all = countAttendanceStatuses(
				input.statuses.map((row) => row.status),
			);
			const counts = {
				PRESENT: all.PRESENT,
				ABSENT: all.ABSENT,
				LATE: all.LATE,
			};
			const result: AttendanceResult = {
				message: live ? "Attendance updated" : "Attendance recorded",
				attendanceId: saved.id,
				classroom: card.classroom,
				date: card.date,
				replaced: Boolean(live),
				counts,
			};
			const execution = await tx.assistantToolExecution.create({
				data: {
					schoolProfileId: actor.schoolId,
					conversationId: proposal.conversationId,
					runId: proposal.runId,
					toolName: attendanceDraftToolName,
					capability: "attendance.write",
					isMutation: true,
					input: jsonValue(input),
				},
				select: { id: true },
			});
			const receipt = await completeAssistantMutation(tx, {
				executionId: execution.id,
				runId: proposal.runId,
				conversationId: proposal.conversationId,
				schoolId: actor.schoolId,
				userId: actor.userId,
				userName: actor.userName,
				toolName: attendanceDraftToolName,
				title: result.message,
				description: `${result.message} for ${card.classroom.name} on ${card.date}: ${counts.PRESENT} present, ${counts.ABSENT} absent, ${counts.LATE} late.`,
				output: result,
			});
			const completed = { ...result, receipt };
			await tx.assistantActionProposal.update({
				where: { id: proposal.id },
				data: {
					status: "completed",
					completedAt: new Date(),
					result: jsonValue(completed),
				},
			});
			return completed;
		},
		{ maxWait: 10_000, timeout: 30_000 },
	);
}
