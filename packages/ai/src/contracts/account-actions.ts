import { z } from "zod";

const name = z.string().trim().min(1).max(160);
const id = z.string().min(1).max(191);
const date = z.string().date();
export const assistantMoney = z
	.union([z.number(), z.string().trim().max(24)])
	.transform((value) => {
		if (typeof value === "number") return value;
		const normalized = value
			.replace(/[٠-٩۰-۹]/g, (digit) =>
				String(digit.charCodeAt(0) - (digit >= "۰" ? 0x06f0 : 0x0660)),
			)
			.replace(/[٬,\s]/g, "")
			.replace("٫", ".");
		return /^\d+(?:\.\d{1,2})?$/.test(normalized)
			? Number(normalized)
			: Number.NaN;
	})
	.pipe(
		z
			.number()
			.finite()
			.positive()
			.max(1_000_000_000)
			.refine(
				(amount) => Math.abs(amount * 100 - Math.round(amount * 100)) < 0.0001,
			),
	);

const paymentDetails = {
	method: z.enum(["Bank Transfer", "Cash", "Cheque"]).optional(),
	date: date.optional(),
	reference: z.string().trim().min(1).max(120).optional(),
};

export function studentFeeLabel(value: string) {
	const name = value
		.normalize("NFKC")
		.toLowerCase()
		.replace(/\p{M}/gu, "")
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
	if (
		[
			"form",
			"form fee",
			"admission form",
			"admission form fee",
			"admission fee",
			"entrance form",
			"استمارة",
			"استمارة القبول",
			"استمارة التسجيل",
			"رسوم الاستمارة",
		].includes(name)
	)
		return "admission form";
	if (
		[
			"fee",
			"school fee",
			"school fees",
			"term fee",
			"term fees",
			"tuition",
			"tuition fee",
			"tuition fees",
			"رسوم المدرسة",
			"الرسوم الدراسية",
		].includes(name)
	)
		return "tuition";
	return name;
}

const studentPaymentLine = z
	.object({
		name,
		amount: assistantMoney,
		fee: z.string().trim().max(120).optional(),
		paidForTerm: z.enum(["current", "previous", "other"]).optional(),
	})
	.strict();

export const studentPaymentDraft = z
	.object({
		students: z.array(studentPaymentLine).min(1).max(12),
		transferTotal: assistantMoney.optional(),
		...paymentDetails,
	})
	.strict();

const salaryStatus = z.enum(["paid", "unpaid"]);

export const salaryDraft = z
	.object({
		name,
		amount: assistantMoney,
		salaryMode: z.enum(["existing", "one_off"]).optional(),
		salaryStatus: salaryStatus.optional(),
		...paymentDetails,
	})
	.strict();

export const transferDraft = z
	.object({
		from: name.optional(),
		to: name.optional(),
		amount: assistantMoney,
		note: z.string().trim().max(200).optional(),
	})
	.strict();

export const registrationDraft = z
	.object({
		name,
		givenName: name.optional(),
		surname: name.optional(),
		otherName: name.optional(),
		classroom: name.optional(),
		fees: z
			.array(z.object({ name, amount: assistantMoney }).strict())
			.max(10)
			.default([]),
		admissionType: z
			.enum(["NEW_ADMISSION", "RETURNING", "UNCLASSIFIED"])
			.optional(),
		...paymentDetails,
	})
	.strict();

export const correctionDraft = z
	.object({
		name,
		givenName: name.optional(),
		surname: name.optional(),
		otherName: name.optional(),
	})
	.strict();

export const collectionsQuery = z
	.object({
		period: z.enum(["today", "current_term", "previous_term", "date_range"]),
		from: date.optional(),
		to: date.optional(),
	})
	.strict();

export const paymentCorrectionDraft = z
	.object({
		payer: z.enum(["student", "staff"]),
		name,
		amount: assistantMoney.optional(),
		date: date.optional(),
		change: z.enum(["reverse", "correct"]),
		newAmount: assistantMoney.optional(),
		newDate: date.optional(),
		reason: z.string().trim().max(200).optional(),
	})
	.strict();

export const paymentCorrectionCandidate = z.object({
	id,
	name,
	amount: z.number(),
	date,
	method: z.string().nullable().optional(),
	reference: z.string().nullable().optional(),
	purpose: z.string().nullable().optional(),
	term: z.string().nullable().optional(),
	ledgerClosed: z.boolean(),
	canCorrect: z.boolean(),
	maxAmount: z.number().nullable().optional(),
});

export const expenseCategory = z.enum(["purchase", "service"]);

/** Model input for general school spending that is not salary. */
export const expenseDraft = z
	.object({
		purpose: name,
		payee: name.optional(),
		amount: assistantMoney.optional(),
		category: expenseCategory.optional(),
		account: name.optional(),
		receiptAttachmentId: id.optional(),
		...paymentDetails,
	})
	.strict();

/** Printed facts read from the attached receipt; evidence for review only. */
export const expenseReceipt = z.object({
	attachmentId: id,
	fileName: z.string().max(255).nullable().optional(),
	available: z.boolean(),
	amount: z.number().nullable().optional(),
	date: date.nullable().optional(),
	reference: z.string().max(120).nullable().optional(),
	reason: z.string().max(200).nullable().optional(),
});

const candidate = z.object({
	id,
	name,
	detail: z.string().nullable().optional(),
});
const candidates = z.array(candidate).max(12);
const studentCandidates = z
	.array(
		candidate.extend({
			enrollment: z
				.enum(["enrolled", "not_enrolled", "needs_review"])
				.optional(),
			exactName: z.boolean().optional(),
		}),
	)
	.max(12);

export const accountActionCard = z.discriminatedUnion("action", [
	studentPaymentDraft.extend({
		action: z.literal("student_payment"),
		students: z
			.array(studentPaymentLine.extend({ paidForTermId: id.optional() }))
			.min(1)
			.max(12),
		matches: z.array(studentCandidates).max(12),
		canEnroll: z.boolean().optional(),
		classroomId: id.optional(),
	}),
	salaryDraft.extend({
		action: z.literal("staff_payment"),
		matches: candidates,
	}),
	transferDraft.extend({
		action: z.literal("transfer"),
		fromId: id.optional(),
		toId: id.optional(),
	}),
	registrationDraft.extend({
		action: z.literal("register_student"),
		classroomId: id.optional(),
		matches: studentCandidates.optional(),
	}),
	correctionDraft.extend({
		action: z.literal("correct_student"),
		matches: candidates,
	}),
	paymentCorrectionDraft.extend({
		action: z.literal("payment_correction"),
		matches: z.array(paymentCorrectionCandidate).max(8),
	}),	expenseDraft.extend({
		action: z.literal("school_expense"),
		accountId: id.optional(),
		term: z.string().max(200).nullable().optional(),
		ledgerClosed: z.boolean().optional(),
		receipt: expenseReceipt.optional(),
	}),
]);

type AccountPerson = { id: string; name: string; detail?: string | null };
type AccountStudent = AccountPerson & {
	enrollment?: "enrolled" | "not_enrolled" | "needs_review";
	exactName?: boolean;
};
type PaymentHints = {
	method?: "Bank Transfer" | "Cash" | "Cheque";
	date?: string;
	reference?: string;
};
export type AssistantAccountAction =
	| (PaymentHints & {
			action: "student_payment";
			students: (z.output<typeof studentPaymentLine> & {
				paidForTermId?: string;
			})[];
			matches: AccountStudent[][];
			canEnroll?: boolean;
			classroomId?: string;
			transferTotal?: number;
	  })
	| (PaymentHints & {
			action: "staff_payment";
			name: string;
			amount: number;
			salaryMode?: "existing" | "one_off";
			salaryStatus?: "paid" | "unpaid";
			matches: AccountPerson[];
	  })
	| {
			action: "transfer";
			from?: string;
			to?: string;
			amount: number;
			note?: string;
			fromId?: string;
			toId?: string;
	  }
	| (PaymentHints & {
			action: "register_student";
			name: string;
			givenName?: string;
			surname?: string;
			otherName?: string;
			classroom?: string;
			classroomId?: string;
			matches?: AccountStudent[];
			fees: { name: string; amount: number }[];
			admissionType?: "NEW_ADMISSION" | "RETURNING" | "UNCLASSIFIED";
	  })
	| {
			action: "correct_student";
			name: string;
			givenName?: string;
			surname?: string;
			otherName?: string;
			matches: AccountPerson[];
	  }
	| (z.output<typeof paymentCorrectionDraft> & {
			action: "payment_correction";
			matches: z.output<typeof paymentCorrectionCandidate>[];
	  })
	| (z.output<typeof expenseDraft> & {
			action: "school_expense";
			accountId?: string;
			term?: string | null;
			ledgerClosed?: boolean;
			receipt?: z.output<typeof expenseReceipt>;
	  });

export function parseAccountActionCard(
	value: unknown,
): AssistantAccountAction | null {
	const result = accountActionCard.safeParse(value);
	return result.success ? (result.data as AssistantAccountAction) : null;
}

const submittedPayment = {
	method: paymentDetails.method,
	date: paymentDetails.date,
	reference: paymentDetails.reference,
};

export const paymentCorrectionSubmission = z
	.object({
		action: z.literal("payment_correction"),
		paymentId: id,
		change: z.enum(["reverse", "correct"]),
		amount: assistantMoney.optional(),
		date: date.optional(),
		reason: z.string().trim().max(200).optional(),
	})
	.strict();

export const schoolExpenseSubmission = z
	.object({
		action: z.literal("school_expense"),
		purpose: name,
		payee: name.optional(),
		amount: assistantMoney,
		category: expenseCategory,
		streamId: id,
		...submittedPayment,
		date,
	})
	.strict();

export const accountActionSubmission = z.discriminatedUnion("action", [
	z
		.object({
			action: z.literal("student_payment"),
			lines: z
				.array(
					z
						.object({ studentId: id, chargeId: id, amount: assistantMoney })
						.strict(),
				)
				.min(1)
				.max(24),
			...submittedPayment,
		})
		.strict(),
	z
		.object({
			action: z.literal("staff_payment"),
			staffId: id,
			chargeId: id.optional(),
			streamId: id.optional(),
			amount: assistantMoney,
			salaryStatus: salaryStatus.optional(),
			...submittedPayment,
		})
		.strict(),
	z
		.object({
			action: z.literal("transfer"),
			fromId: id,
			toId: id,
			amount: assistantMoney,
			note: z.string().trim().min(1).max(200),
		})
		.strict(),
	paymentCorrectionSubmission,
	schoolExpenseSubmission,
]);

export const moneyDraftToolNames = {
	student_payment: "prepareStudentCollection",
	staff_payment: "prepareStaffSalary",
	transfer: "prepareAccountTransfer",
	payment_correction: "preparePaymentCorrection",
	school_expense: "prepareSchoolExpense",
} as const;
