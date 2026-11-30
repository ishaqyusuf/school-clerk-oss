import { z } from "zod";

const text = z.string().trim().min(1).max(80);

/** Rows the model and chat card may see. Totals always cover every match. */
export const outstandingFeesRowLimit = 40;

export const outstandingFeesQuery = z
	.object({
		term: z.enum(["current", "previous", "named", "all"]).default("current"),
		termName: text.optional(),
		classroom: text
			.optional()
			.describe(
				"Class exactly as the user wrote it, keeping any arm letter such as A or ب. A name without an arm includes every arm.",
			),
		fee: text.optional(),
		feeType: z.enum(["TUITION_FEE", "BOOK", "SERVICE", "OTHER"]).optional(),
	})
	.strict();

const money = z.number().finite().nonnegative();

export const outstandingFeesResult = z.object({
	term: z.string(),
	filters: z.object({
		classrooms: z.array(z.string()).max(outstandingFeesRowLimit),
		fee: z.string().nullable(),
		feeType: z.string().nullable(),
	}),
	totalOutstanding: money,
	studentCount: z.number().int().nonnegative(),
	chargeCount: z.number().int().nonnegative(),
	classCount: z.number().int().nonnegative(),
	classes: z
		.array(
			z.object({
				classroomId: z.string().nullable(),
				name: z.string(),
				outstanding: money,
				studentCount: z.number().int().nonnegative(),
			}),
		)
		.max(outstandingFeesRowLimit),
	students: z
		.array(
			z.object({
				studentId: z.string(),
				name: z.string(),
				classroomId: z.string().nullable(),
				classroom: z.string(),
				outstanding: money,
				fees: z.array(z.string()).max(6),
			}),
		)
		.max(outstandingFeesRowLimit),
	truncated: z.boolean(),
	href: z.string(),
});

export type OutstandingFeesQuery = z.infer<typeof outstandingFeesQuery>;
export type OutstandingFeesResult = z.infer<typeof outstandingFeesResult>;

export function parseOutstandingFees(value: unknown) {
	const parsed = outstandingFeesResult.safeParse(value);
	return parsed.success ? parsed.data : null;
}
