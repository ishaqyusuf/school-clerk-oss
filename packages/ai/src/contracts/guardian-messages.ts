import { z } from "zod";
import { outstandingFeesQuery } from "./outstanding-fees";

export const guardianMessagesToolName = "prepareGuardianMessages";

/** Hard ceilings: one approval never fans out further than this. */
export const guardianMessageBatchLimit = 80;
export const guardianMessageHourlyLimit = 200;

const text = z.string().trim().min(1).max(120);

export const guardianMessageKinds = ["fee_reminder", "payment_receipt"] as const;
export const guardianMessageChannels = ["email", "sms", "whatsapp"] as const;
export type GuardianMessageKind = (typeof guardianMessageKinds)[number];
export type GuardianMessageChannel = (typeof guardianMessageChannels)[number];

const studentRef = z
	.object({
		studentId: z.string().min(1).max(191).optional(),
		name: text.optional(),
	})
	.strict()
	.refine((value) => value.studentId || value.name, "Name the student.");

export const guardianMessagesInput = z
	.object({
		kind: z.enum(guardianMessageKinds),
		students: z
			.array(studentRef)
			.max(40)
			.optional()
			.describe(
				"Fee reminders for named students. Use studentId from context records when available.",
			),
		owing: outstandingFeesQuery
			.optional()
			.describe(
				"Fee reminders for everyone on a who-owes list, using the same filters as readOutstandingFees (term, classroom, fee).",
			),
		payment: z
			.object({
				student: studentRef,
				amount: z.number().positive().optional(),
				date: z
					.string()
					.regex(/^\d{4}-\d{2}-\d{2}$/)
					.optional(),
			})
			.strict()
			.optional()
			.describe("The recorded payment a receipt is for."),
		note: z.string().trim().max(300).optional(),
	})
	.strict();

export type GuardianMessagesInput = z.infer<typeof guardianMessagesInput>;

export const guardianSkipReasons = [
	"no_contact",
	"no_guardian",
	"already_sent",
	"settled",
	"excluded",
] as const;
export type GuardianSkipReason = (typeof guardianSkipReasons)[number];

const message = z.object({
	key: z.string(),
	guardianId: z.string(),
	guardianName: z.string(),
	relation: z.string().nullable(),
	address: z.string(),
	studentId: z.string(),
	studentName: z.string(),
	classroom: z.string().nullable(),
	amount: z.number().nonnegative(),
	fees: z.array(z.string()).max(8),
	paymentId: z.string().nullable(),
	paidAt: z.string().nullable(),
	method: z.string().nullable(),
	reference: z.string().nullable(),
	subject: z.string(),
	body: z.string(),
});

const skipped = z.object({
	studentId: z.string(),
	studentName: z.string(),
	guardianId: z.string().nullable(),
	guardianName: z.string().nullable(),
	reason: z.enum(guardianSkipReasons),
});

export const guardianChannelStatus = z.object({
	channel: z.enum(guardianMessageChannels),
	available: z.boolean(),
	reason: z.string().nullable(),
});

export const guardianMessagesCard = z.object({
	action: z.literal("guardian_messages"),
	kind: z.enum(guardianMessageKinds),
	channel: z.enum(guardianMessageChannels),
	channels: z.array(guardianChannelStatus),
	school: z.string(),
	term: z.string().nullable(),
	/** Fee scope re-checked at send time so a settled balance is never chased. */
	scope: z.object({
		termId: z.string().nullable(),
		fee: z.string().nullable(),
		feeType: z.string().nullable(),
	}),
	note: z.string().nullable(),
	messages: z.array(message).max(guardianMessageBatchLimit),
	skipped: z.array(skipped).max(guardianMessageBatchLimit * 2),
	unresolved: z.array(z.string()).max(40),
	truncated: z.boolean(),
	dryRun: z.boolean(),
});

export type GuardianMessage = z.infer<typeof message>;
export type GuardianMessageSkip = z.infer<typeof skipped>;
export type GuardianMessagesCard = z.infer<typeof guardianMessagesCard>;

export const guardianDeliveryStatuses = [
	"sent",
	"dry_run",
	"failed",
	"skipped",
] as const;

export const guardianMessagesSendInput = z
	.object({
		draftId: z.string().min(1).max(191),
		exclude: z.array(z.string().max(400)).max(guardianMessageBatchLimit).default([]),
	})
	.strict();

export const guardianMessagesResult = z.object({
	message: z.string(),
	kind: z.enum(guardianMessageKinds),
	channel: z.enum(guardianMessageChannels),
	sent: z.number().int().nonnegative(),
	dryRun: z.number().int().nonnegative(),
	failed: z.number().int().nonnegative(),
	skipped: z.number().int().nonnegative(),
	deliveries: z.array(
		z.object({
			key: z.string(),
			guardianName: z.string().nullable(),
			studentName: z.string(),
			status: z.enum(guardianDeliveryStatuses),
			reason: z.string().nullable(),
		}),
	),
});
export type GuardianMessagesResult = z.infer<typeof guardianMessagesResult>;

export function parseGuardianMessagesCard(value: unknown) {
	const parsed = guardianMessagesCard.safeParse(value);
	return parsed.success ? parsed.data : null;
}

export function parseGuardianMessagesResult(value: unknown) {
	const parsed = guardianMessagesResult.safeParse(value);
	return parsed.success ? parsed.data : null;
}

/** a•••@mail.com — enough to recognise an address without exposing it. */
export function maskEmail(email: string) {
	const [local = "", domain = ""] = email.split("@");
	if (!domain) return "•••";
	return `${local.slice(0, 1)}•••@${domain}`;
}

export const guardianSkipLabels: Record<GuardianSkipReason, string> = {
	no_contact: "No email on file",
	no_guardian: "No guardian linked",
	already_sent: "Already sent",
	settled: "Balance already settled",
	excluded: "Removed before sending",
};
