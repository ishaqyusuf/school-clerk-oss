import {
	type RankedStudent,
	type ReportCardsQuery,
	type ReportCardsResult,
	type ResultsScopeDenied,
	type ResultsSummaryQuery,
	type ResultsSummaryResult,
	assistantToolInfo,
	reportCardsQuery,
	resultsBands,
	resultsRowLimit,
	resultsSubjectLimit,
	resultsSummaryQuery,
} from "@school-clerk/ai/contracts";
import { classroomDisplayName } from "@school-clerk/utils";
import { formatStudentName } from "@school-clerk/utils/student-name";
import { tool, type ToolSet } from "ai";
import type { TRPCContext } from "../trpc/init";
import type { AssistantActor } from "./actor";
import { labelMatches, resolveTerm } from "./outstanding-fees";

export const resultsSummaryToolName = "readResultsSummary";
export const reportCardsToolName = "openReportCards";

const classroomScanLimit = 200;
const subjectScanLimit = 60;
const rosterLimit = 400;
/** Selected report cards travel in the page URL; larger classes open unselected. */
const printOrderLimit = 120;
/** The PDF route accepts at most 200 report cards. */
const pdfLimit = 200;

// ── Pure summary math ──────────────────────────────────────────────────────

export type ResultsStudent = { termFormId: string; studentId: string; name: string };
export type ResultsAssessment = {
	id: number;
	obtainable: number | null;
	percentageObtainable: number | null;
};
export type ResultsSubject = {
	id: string;
	title: string;
	assessments: ResultsAssessment[];
};
/** Key: `${assessmentId}:${termFormId}`. A null value means no score. */
export type ResultsScores = Map<string, number | null>;

export const scoreKey = (assessmentId: number, termFormId: string) =>
	`${assessmentId}:${termFormId}`;

/** Weighted like the printed report card: obtained scaled to the assessment's weight. */
export function weightedScore(
	assessment: ResultsAssessment,
	obtained: number | null | undefined,
) {
	if (obtained == null || !Number.isFinite(obtained)) return null;
	const weight = assessment.percentageObtainable ?? 0;
	if (weight === assessment.obtainable) return obtained;
	return weight && assessment.obtainable
		? (obtained / assessment.obtainable) * weight
		: null;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

export function bandIndex(percent: number) {
	// Floors like the report card's comment bands: 89.6 → 80–89.
	const value = Math.min(100, Math.max(0, Math.floor(percent)));
	return resultsBands.findIndex((band) => value >= band.min && value <= band.max);
}

export function summarizeClassResults({
	students,
	subjects,
	scores,
	count = 5,
}: {
	students: ResultsStudent[];
	subjects: ResultsSubject[];
	scores: ResultsScores;
	count?: number;
}) {
	const assessments = subjects.flatMap((subject) =>
		subject.assessments
			.filter((assessment) => (assessment.percentageObtainable ?? 0) > 0)
			.map((assessment) => ({ ...assessment, subject: subject.title })),
	);
	const maximum = assessments.reduce(
		(total, assessment) => total + (assessment.percentageObtainable ?? 0),
		0,
	);
	const missingBySubject = new Map<string, number>();
	const rows = students.map((student) => {
		let score = 0;
		let recorded = 0;
		const missingSubjects: string[] = [];
		for (const assessment of assessments) {
			const value = weightedScore(
				assessment,
				scores.get(scoreKey(assessment.id, student.termFormId)),
			);
			if (value == null) {
				if (!missingSubjects.includes(assessment.subject))
					missingSubjects.push(assessment.subject);
				continue;
			}
			score += value;
			recorded += 1;
		}
		for (const subject of missingSubjects)
			missingBySubject.set(subject, (missingBySubject.get(subject) ?? 0) + 1);
		return {
			...student,
			score,
			recorded,
			missingCount: assessments.length - recorded,
			missingSubjects,
			percent: maximum > 0 ? Math.min(100, (score / maximum) * 100) : 0,
		};
	});
	const scored = rows
		.filter((row) => row.recorded > 0)
		.sort(
			(a, b) =>
				b.score - a.score ||
				a.name.localeCompare(b.name) ||
				a.termFormId.localeCompare(b.termFormId),
		);
	const rank = (row: (typeof scored)[number]): RankedStudent => ({
		studentId: row.studentId,
		name: row.name,
		// Ties share a position, as on the report card.
		position: scored.filter((other) => other.score > row.score).length + 1,
		percent: round1(row.percent),
		incomplete: row.missingCount > 0,
	});
	const limit = Math.min(10, Math.max(1, count));
	const top = scored.slice(0, limit);
	const bottomCount = Math.min(limit, scored.length - top.length);
	const bottom = scored.slice(scored.length - bottomCount).reverse();
	const distribution = resultsBands.map((band) => ({
		label: band.label,
		count: 0,
	}));
	for (const row of scored) {
		const band = distribution[bandIndex(row.percent)];
		if (band) band.count += 1;
	}
	const missingRows = rows
		.filter((row) => row.missingCount > 0)
		.sort(
			(a, b) =>
				b.missingCount - a.missingCount ||
				a.name.localeCompare(b.name) ||
				a.termFormId.localeCompare(b.termFormId),
		);
	const first = scored[0];
	const last = scored.at(-1);
	return {
		subjectCount: subjects.filter((subject) =>
			subject.assessments.some((a) => (a.percentageObtainable ?? 0) > 0),
		).length,
		assessmentCount: assessments.length,
		enrolled: students.length,
		scored: scored.length,
		complete: rows.filter(
			(row) => assessments.length > 0 && row.missingCount === 0,
		).length,
		average: scored.length
			? round1(
					scored.reduce((total, row) => total + row.percent, 0) /
						scored.length,
				)
			: null,
		highest: first ? rank(first) : null,
		lowest: last ? rank(last) : null,
		distribution,
		top: top.map(rank),
		bottom: bottom.map(rank),
		missing: {
			students: missingRows.length,
			scores: missingRows.reduce((total, row) => total + row.missingCount, 0),
			bySubject: [...missingBySubject.entries()]
				.map(([subject, students]) => ({ subject, students }))
				.sort(
					(a, b) =>
						b.students - a.students || a.subject.localeCompare(b.subject),
				)
				.slice(0, resultsSubjectLimit),
			rows: missingRows.slice(0, resultsRowLimit).map((row) => ({
				studentId: row.studentId,
				name: row.name,
				subjects: row.missingSubjects.slice(0, 6),
				missingCount: row.missingCount,
			})),
			truncated: missingRows.length > resultsRowLimit,
		},
		ranking: scored.slice(0, resultsRowLimit).map(rank),
		rankingTruncated: scored.length > resultsRowLimit,
		missingTermFormIds: missingRows.map((row) => row.termFormId),
	};
}

// ── Report card links ──────────────────────────────────────────────────────

export function reportCardLinks({
	teacher,
	termId,
	classroomId,
	termFormIds,
}: {
	teacher: boolean;
	termId: string;
	classroomId: string;
	termFormIds: string[];
}) {
	const page = new URLSearchParams({
		termId,
		departmentId: classroomId,
		activeDepts: classroomId,
	});
	if (termFormIds.length && termFormIds.length <= printOrderLimit)
		page.set("printOrder", termFormIds.join(","));
	const pdf =
		termFormIds.length && termFormIds.length <= pdfLimit
			? `/api/pdf/report-card?${new URLSearchParams({
					termFormIds: termFormIds.join(","),
					termId,
				})}`
			: null;
	return {
		href: `${teacher ? "/teacher/reports" : "/academic/reports"}?${page}`,
		pdfHref: pdf,
	};
}

// ── Loading ────────────────────────────────────────────────────────────────

/** Isolates a name so Arabic class or subject names don't reorder English text. */
const isolate = (value: string) => `\u2068${value}\u2069`;

class ScopeDenied extends Error {
	constructor(readonly denial: ResultsScopeDenied) {
		super(denial.message);
	}
}

const fold = (value: string) =>
	value
		.normalize("NFKC")
		.toLocaleLowerCase()
		.replace(/[ً-ٰٟ]/g, "")
		.replace(/[·/\\,.\-_]+/g, " ")
		.split(/\s+/)
		.filter(Boolean)
		.join(" ");

function pickByLabel<T>(
	rows: T[],
	query: string,
	labels: (row: T) => string[],
) {
	const exact = rows.filter((row) =>
		labels(row).some((label) => fold(label) === fold(query)),
	);
	return exact.length
		? exact
		: rows.filter((row) =>
				labels(row).some((label) => labelMatches(label, query)),
			);
}

async function teacherClassLabels(
	ctx: TRPCContext,
	actor: AssistantActor,
	ids: string[],
) {
	if (!ids.length) return [];
	const rows = await ctx.db.classRoomDepartment.findMany({
		where: { id: { in: ids }, schoolProfileId: actor.schoolId, deletedAt: null },
		orderBy: [{ departmentLevel: "asc" }, { id: "asc" }],
		take: resultsRowLimit,
		select: { departmentName: true, classRoom: { select: { name: true } } },
	});
	return rows.map((row) =>
		classroomDisplayName({
			className: row.classRoom?.name,
			departmentName: row.departmentName,
		}),
	);
}

type ClassResults = Awaited<ReturnType<typeof loadClassResults>>;

export async function loadClassResults(
	ctx: TRPCContext,
	actor: AssistantActor,
	// Derived from the contract so builds without strictNullChecks agree.
	input: Pick<ResultsSummaryQuery, "classroom" | "term" | "termName"> &
		Partial<Pick<ResultsSummaryQuery, "subject" | "count">>,
) {
	const scope = actor.teacherScope;
	const request = [input.subject, input.classroom].filter(Boolean).join(" · ");
	const deny = async (message: string): Promise<never> => {
		throw new ScopeDenied({
			kind: "results_scope",
			request,
			message,
			classes: await teacherClassLabels(
				ctx,
				actor,
				scope?.classroomDepartmentIds ?? [],
			),
		});
	};
	const term = await resolveTerm(ctx, actor, {
		term: input.term,
		termName: input.termName,
	});
	if (!term) throw new Error("Choose a term.");
	// Teacher assignments are per term; only the active term's are known.
	if (scope && term.id !== actor.termId)
		await deny("Teachers can review results for this term's classes only.");

	const classrooms = await ctx.db.classRoomDepartment.findMany({
		where: {
			schoolProfileId: actor.schoolId,
			deletedAt: null,
			classRoom: { schoolSessionId: term.sessionId, deletedAt: null },
		},
		orderBy: [{ departmentLevel: "asc" }, { id: "asc" }],
		take: classroomScanLimit,
		select: {
			id: true,
			departmentName: true,
			classRoom: { select: { name: true } },
		},
	});
	const labelled = classrooms.map((row) => ({
		id: row.id,
		label: classroomDisplayName({
			className: row.classRoom?.name,
			departmentName: row.departmentName,
		}),
		full: [row.classRoom?.name, row.departmentName].filter(Boolean).join(" "),
	}));
	const matches = pickByLabel(labelled, input.classroom, (row) => [
		row.label,
		row.full,
	]);
	if (!matches.length) throw new Error(`No class matched "${input.classroom}".`);
	if (matches.length > 1)
		throw new Error(
			`"${input.classroom}" matches ${matches
				.slice(0, 8)
				.map((row) => row.label)
				.join(", ")}. Ask which class.`,
		);
	const classroom = matches[0] as (typeof labelled)[number];
	if (scope && !scope.classroomDepartmentIds.includes(classroom.id))
		await deny(`${isolate(classroom.label)} isn't one of your classes.`);

	const allSubjects = await ctx.db.departmentSubject.findMany({
		where: {
			classRoomDepartmentId: classroom.id,
			sessionTermId: term.id,
			deletedAt: null,
		},
		orderBy: [{ subject: { title: "asc" } }, { id: "asc" }],
		take: subjectScanLimit,
		select: {
			id: true,
			subject: { select: { title: true } },
			assessments: {
				where: { deletedAt: null, isGroup: false, percentageObtainable: { gt: 0 } },
				orderBy: [{ index: "asc" }, { id: "asc" }],
				select: { id: true, obtainable: true, percentageObtainable: true },
			},
		},
	});
	const visible = scope
		? allSubjects.filter((row) => scope.departmentSubjectIds.includes(row.id))
		: allSubjects;
	let subjects = visible;
	let subjectLabel: string | null = null;
	if (input.subject) {
		const subjectQuery = input.subject;
		const found = pickByLabel(allSubjects, subjectQuery, (row) => [
			row.subject.title,
		]);
		if (!found.length)
			throw new Error(
				`No subject matched "${subjectQuery}" in ${classroom.label}. Subjects: ${visible
					.map((row) => row.subject.title)
					.join(", ")}.`,
			);
		subjects = found.filter((row) => visible.includes(row));
		if (!subjects.length)
			await deny(
				`You don't teach ${isolate(found[0]?.subject.title ?? subjectQuery)} in ${isolate(classroom.label)}.`,
			);
		subjectLabel = subjects[0]?.subject.title ?? subjectQuery;
	}

	const termForms = await ctx.db.studentTermForm.findMany({
		where: {
			classroomDepartmentId: classroom.id,
			sessionTermId: term.id,
			schoolProfileId: actor.schoolId,
			deletedAt: null,
			registrationReviewStatus: { not: "REJECTED" },
			student: { deletedAt: null, schoolProfileId: actor.schoolId },
		},
		// Same order as the report page's class list.
		orderBy: [{ student: { gender: "asc" } }, { student: { name: "asc" } }, { id: "asc" }],
		take: rosterLimit,
		select: {
			id: true,
			student: {
				select: { id: true, name: true, surname: true, otherName: true },
			},
		},
	});
	const assessmentIds = subjects.flatMap((row) =>
		row.assessments.map((assessment) => assessment.id),
	);
	const records =
		assessmentIds.length && termForms.length
			? await ctx.db.studentAssessmentRecord.findMany({
					where: {
						deletedAt: null,
						classSubjectAssessmentId: { in: assessmentIds },
						studentTermFormId: { in: termForms.map((row) => row.id) },
					},
					select: {
						classSubjectAssessmentId: true,
						studentTermFormId: true,
						obtained: true,
					},
				})
			: [];
	const scores: ResultsScores = new Map();
	for (const record of records)
		if (record.classSubjectAssessmentId != null && record.studentTermFormId)
			scores.set(
				scoreKey(record.classSubjectAssessmentId, record.studentTermFormId),
				record.obtained,
			);
	const students = termForms.map((row) => ({
		termFormId: row.id,
		studentId: row.student?.id ?? row.id,
		name: formatStudentName(row.student ?? {}, ctx.profile.studentNameFormat),
	}));
	const summary = summarizeClassResults({
		students,
		subjects: subjects.map((row) => ({
			id: row.id,
			title: row.subject.title,
			assessments: row.assessments,
		})),
		scores,
		count: input.count,
	});
	return {
		term,
		classroom,
		subjectLabel,
		subjectsCovered:
			scope && !input.subject && visible.length < allSubjects.length
				? ("assigned" as const)
				: ("all" as const),
		summary,
		reportCards: {
			...reportCardLinks({
				teacher: Boolean(scope),
				termId: term.id,
				classroomId: classroom.id,
				termFormIds: termForms.map((row) => row.id),
			}),
			studentCount: termForms.length,
			incompleteCount: summary.missing.students,
		},
	};
}

const recordHref = "/academic/assessments";

function toSummary(loaded: ClassResults): ResultsSummaryResult {
	const { missingTermFormIds: _ids, assessmentCount: _count, ...summary } =
		loaded.summary;
	return {
		kind: "results_summary",
		term: loaded.term.label,
		classroom: loaded.classroom.label,
		subject: loaded.subjectLabel,
		subjectsCovered: loaded.subjectsCovered,
		...summary,
		reportCards: loaded.reportCards,
		recordHref,
	};
}

export async function readResultsSummary(
	ctx: TRPCContext,
	actor: AssistantActor,
	input: ResultsSummaryQuery,
) {
	return toSummary(await loadClassResults(ctx, actor, input));
}

export async function readReportCards(
	ctx: TRPCContext,
	actor: AssistantActor,
	input: ReportCardsQuery,
): Promise<ReportCardsResult> {
	const loaded = await loadClassResults(ctx, actor, { ...input, count: 1 });
	return {
		kind: "report_cards",
		term: loaded.term.label,
		classroom: loaded.classroom.label,
		subjectCount: loaded.summary.subjectCount,
		missingStudents: loaded.summary.missing.students,
		missing: loaded.summary.missing,
		reportCards: loaded.reportCards,
		recordHref,
	};
}

// ── Tools ──────────────────────────────────────────────────────────────────

export function buildResultsTools(
	ctx: TRPCContext,
	actor: AssistantActor,
	assertAccess: (name: string) => Promise<void>,
): ToolSet {
	const run = async <T>(name: string, read: () => Promise<T>) => {
		await assertAccess(name);
		const info = assistantToolInfo(name);
		const base = {
			toolId: name,
			toolVersion: 1,
			observedAt: new Date().toISOString(),
			sources: info ? [{ label: info.title, href: info.href }] : [],
			invalidationTags: [],
		};
		try {
			return { ...base, status: "success", data: await read() };
		} catch (error) {
			if (error instanceof ScopeDenied)
				return { ...base, status: "denied", data: error.denial };
			throw error;
		}
	};
	const tools: ToolSet = {
		[resultsSummaryToolName]: tool({
			description:
				"Summarise recorded assessment results for one class, overall (all subjects, report-card totals) or for one subject: average, highest and lowest, a score distribution, students missing scores, and the top and bottom students. Use for how a class did, who is top or bottom, and which students have missing scores. Pass the class exactly as written, keeping any arm letter. Term is current by default, previous, or named with termName. If the subject name doesn't match, the error lists the class's subjects: retry with the closest one. The chat shows a card with the full list, so reply with a short summary instead of repeating rows. Read-only.",
			inputSchema: resultsSummaryQuery,
			execute: (input) =>
				run(resultsSummaryToolName, () => readResultsSummary(ctx, actor, input)),
		}),
		[reportCardsToolName]: tool({
			description:
				"Show a card linking to the existing report card page for one class and term, with the class's report cards selected for printing, and how many students still have missing scores. Use for print, preview or open report cards. Nothing opens or prints by itself: tell the user to use Open report cards on the card and print from that page. Never say the page is open or the cards printed. Read-only.",
			inputSchema: reportCardsQuery,
			execute: (input) =>
				run(reportCardsToolName, () => readReportCards(ctx, actor, input)),
		}),
	};
	return Object.fromEntries(
		Object.entries(tools).filter(([name]) => actor.availableTools.includes(name)),
	);
}
