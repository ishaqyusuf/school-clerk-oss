import { z } from "zod";

export const paymentImportModeSchema = z.enum(["STUDENT", "STAFF"]);
export const paymentImportTypeSchema = z.enum([
	"SCHOOL_FEE",
	"ENTRANCE_FORM",
	"BOOK",
	"UNIFORM",
	"WAGE",
]);

const paymentDateSchema = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
	.refine((value) => {
		const date = new Date(`${value}T00:00:00Z`);
		return (
			Number.isFinite(date.getTime()) &&
			date.toISOString().slice(0, 10) === value
		);
	}, "Enter a valid calendar date")
	.optional()
	.nullable();

export const paymentImportSourceRowSchema = z.object({
	lineNumber: z.number().int().positive(),
	paymentDate: paymentDateSchema,
	counterpartyName: z.string().trim().min(1),
	paymentType: paymentImportTypeSchema,
	amount: z.coerce.number().positive(),
	sourceNote: z.string().trim().optional().nullable(),
	recordedDate: paymentDateSchema,
	bankReference: z.string().trim().min(1).max(160).optional().nullable(),
	paymentStatus: z.enum(["PAID", "UNPAID"]).optional(),
	counterpartyId: z.string().optional().nullable(),
	streamId: z.string().optional().nullable(),
	itemId: z.string().optional().nullable(),
	allowDuplicate: z.boolean().optional(),
	skip: z.boolean().optional(),
});

export const verifyPaymentImportSchema = z.object({
	mode: paymentImportModeSchema,
	termId: z.string().min(1),
	feeTermId: z.string().min(1).optional(),
	reviewLedger: z.boolean().optional(),
	rows: z.array(paymentImportSourceRowSchema).min(1).max(1_000),
});

export const startPaymentImportJobSchema = z.object({
	mode: paymentImportModeSchema,
	termId: z.string().min(1),
	feeTermId: z.string().min(1).optional(),
	reviewLedger: z.boolean().optional(),
	method: z.string().trim().optional().nullable(),
	sourceFileName: z.string().trim().optional().nullable(),
	rows: z
		.array(
			paymentImportSourceRowSchema
				.extend({
					paymentDate: paymentDateSchema,
				})
				.superRefine((row, ctx) => {
					if (row.skip) return;
					if (!row.paymentDate && row.paymentStatus !== "UNPAID") {
						ctx.addIssue({
							code: z.ZodIssueCode.custom,
							path: ["paymentDate"],
							message: "Payment date is required",
						});
					}
					if (!row.counterpartyId) {
						ctx.addIssue({
							code: z.ZodIssueCode.custom,
							path: ["counterpartyId"],
							message: "Matched person is required",
						});
					}
					if (!row.streamId) {
						ctx.addIssue({
							code: z.ZodIssueCode.custom,
							path: ["streamId"],
							message: "Finance account is required",
						});
					}
				}),
		)
		.min(1)
		.max(1_000),
});

export const getPaymentImportJobSchema = z
	.object({
		jobId: z.string().optional(),
	})
	.optional();

export const retryPaymentImportJobSchema = z.object({
	jobId: z.string().min(1),
});

export type PaymentImportSourceRow = z.infer<
	typeof paymentImportSourceRowSchema
>;
export type VerifyPaymentImportInput = z.infer<
	typeof verifyPaymentImportSchema
>;
export type StartPaymentImportJobInput = z.infer<
	typeof startPaymentImportJobSchema
>;
