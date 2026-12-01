import { z } from "zod";

const text = z.string().trim().min(1).max(80);

/** Students the model and the chat card may see in any one list. */
export const resultsRowLimit = 40;
/** Subjects listed in the missing-score breakdown. */
export const resultsSubjectLimit = 30;

/** Bands follow the report card's comment bands. */
export const resultsBands = [
	{ label: "0–49", min: 0, max: 49 },
	{ label: "50–59", min: 50, max: 59 },
	{ label: "60–69", min: 60, max: 69 },
	{ label: "70–79", min: 70, max: 79 },
	{ label: "80–89", min: 80, max: 89 },
	{ label: "90–100", min: 90, max: 100 },
] as const;

export const resultsSummaryQuery = z
	.object({
		classroom: text.describe(
			"Class exactly as the user wrote it, keeping any arm letter such as A or ب.",
		),
		subject: text
			.optional()
			.describe(
				"Subject as the user wrote it. Omit for the class overall (all subjects, report-card totals).",
			),
		term: z.enum(["current", "previous", "named"]).default("current"),
		termName: text.optional(),
		count: z
			.number()
			.int()
			.min(1)
			.max(10)
			.default(5)
			.describe("How many students to list at the top and at the bottom."),
	})
	.strict();

export const reportCardsQuery = resultsSummaryQuery
	.pick({ classroom: true, term: true, termName: true })
	.strict();

const percent = z.number().finite().min(0).max(100);
const count = z.number().int().nonnegative();

const rankedStudent = z.object({
	studentId: z.string(),
	name: z.string(),
	position: count,
	percent,
	incomplete: z.boolean(),
});

export const reportCardHandoff = z.object({
	href: z.string(),
	pdfHref: z.string().nullable(),
	studentCount: count,
	incompleteCount: count,
});

const missingScores = z.object({
	students: count,
	scores: count,
	bySubject: z
		.array(z.object({ subject: z.string(), students: count }))
		.max(resultsSubjectLimit),
	rows: z
		.array(
			z.object({
				studentId: z.string(),
				name: z.string(),
				subjects: z.array(z.string()).max(6),
				missingCount: count,
			}),
		)
		.max(resultsRowLimit),
	truncated: z.boolean(),
});

export const resultsSummaryResult = z.object({
	kind: z.literal("results_summary"),
	term: z.string(),
	classroom: z.string(),
	subject: z.string().nullable(),
	/** Teachers' class totals cover only the subjects they teach. */
	subjectsCovered: z.enum(["all", "assigned"]),
	subjectCount: count,
	enrolled: count,
	scored: count,
	complete: count,
	average: percent.nullable(),
	highest: rankedStudent.nullable(),
	lowest: rankedStudent.nullable(),
	distribution: z
		.array(z.object({ label: z.string(), count }))
		.length(resultsBands.length),
	top: z.array(rankedStudent).max(10),
	bottom: z.array(rankedStudent).max(10),
	missing: missingScores,
	ranking: z.array(rankedStudent).max(resultsRowLimit),
	rankingTruncated: z.boolean(),
	reportCards: reportCardHandoff,
	recordHref: z.string(),
});

export const reportCardsResult = z.object({
	kind: z.literal("report_cards"),
	term: z.string(),
	classroom: z.string(),
	subjectCount: count,
	missingStudents: count,
	missing: missingScores,
	reportCards: reportCardHandoff,
	recordHref: z.string(),
});

export const resultsScopeDenied = z.object({
	kind: z.literal("results_scope"),
	request: z.string(),
	message: z.string(),
	classes: z.array(z.string()).max(resultsRowLimit),
});

export type ResultsSummaryQuery = z.infer<typeof resultsSummaryQuery>;
export type ReportCardsQuery = z.infer<typeof reportCardsQuery>;
export type ResultsSummaryResult = z.infer<typeof resultsSummaryResult>;
export type ReportCardsResult = z.infer<typeof reportCardsResult>;
export type ResultsScopeDenied = z.infer<typeof resultsScopeDenied>;
export type RankedStudent = z.infer<typeof rankedStudent>;
export type MissingScores = z.infer<typeof missingScores>;

export function parseResultsSummary(value: unknown) {
	const parsed = resultsSummaryResult.safeParse(value);
	return parsed.success ? parsed.data : null;
}
export function parseReportCards(value: unknown) {
	const parsed = reportCardsResult.safeParse(value);
	return parsed.success ? parsed.data : null;
}
export function parseResultsScopeDenied(value: unknown) {
	const parsed = resultsScopeDenied.safeParse(value);
	return parsed.success ? parsed.data : null;
}
