import {
	type AssistantAccountAction,
	parseAccountActionCard,
	type paymentCorrectionDraft,
	paymentCorrectionSubmission,
} from "@school-clerk/ai/contracts";
import { Prisma } from "@school-clerk/db";
import { formatStudentName } from "@school-clerk/utils/student-name";
import { TRPCError } from "@trpc/server";
import type { z } from "zod";
import {
	assertTermLedgerWritable,
	recordFinancePaymentInTransaction,
	requireFinanceReadAccess,
	reverseFinancePaymentInTransaction,
} from "../db/queries/finance";
import { recordStudentPaymentReceivedActivity } from "../db/queries/finance-activity";
import type { TRPCContext } from "../trpc/init";
import type { AssistantActor } from "./actor";

/*
 * Assistant payment corrections (ADR-0104). The ledger is never edited in
 * place: a reversal cancels the original payment through the canonical
 * finance service, and a correction then posts a new payment on the same
 * charge, collected-in term, method and reference with the corrected amount
 * or date. Both happen in the caller's transaction with the proposal receipt.
 */

type Draft = z.output<typeof paymentCorrectionDraft>;
type Card = Extract<AssistantAccountAction, { action: "payment_correction" }>;
type Tx = Omit<
	TRPCContext["db"],
	"$connect" | "$disconnect" | "$on" | "$transaction" | "$extends" | "$use"
>;

export const correctionMatchLimit = 8;
/** Without a stated date, look back this many days. */
export const correctionLookbackDays = 400;

const lagosDay = new Intl.DateTimeFormat("en-CA", {
	timeZone: "Africa/Lagos",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
});
const naira = new Intl.NumberFormat("en-NG", {
	style: "currency",
	currency: "NGN",
	maximumFractionDigits: 2,
});

export function lagosDate(value: Date) {
	return lagosDay.format(value);
}

export function lagosDayRange(day: string) {
	const start = new Date(`${day}T00:00:00+01:00`);
	return { gte: start, lt: new Date(start.getTime() + 86_400_000) };
}

const cents = (value: number | Prisma.Decimal) =>
	Math.round(Number(value) * 100);

function words(name: string) {
	return name.trim().split(/\s+/).filter(Boolean).slice(0, 8);
}

export function describeCorrection(input: {
	change: "reverse" | "correct";
	person: string;
	original: { amount: number; date: string };
	corrected?: { amount: number; date: string };
}) {
	const was = `${naira.format(input.original.amount)} on ${input.original.date}`;
	if (input.change === "reverse" || !input.corrected)
		return `Reversed ${was} for ${input.person}`;
	const parts = [
		input.corrected.amount !== input.original.amount &&
			`${naira.format(input.original.amount)} → ${naira.format(input.corrected.amount)}`,
		input.corrected.date !== input.original.date &&
			`${input.original.date} → ${input.corrected.date}`,
	].filter(Boolean);
	return `Corrected payment for ${input.person}: ${parts.join(", ")}`;
}

/** Bounded search for recorded payments matching a correction request. */
export async function findCorrectablePayments(
	ctx: TRPCContext,
	actor: AssistantActor,
	input: Draft,
): Promise<Card["matches"]> {
	requireFinanceReadAccess(ctx);
	const schoolProfileId = actor.schoolId;
	const nameFilter = words(input.name);
	if (!nameFilter.length) return [];
	const payments = await ctx.db.financePayment.findMany({
		where: {
			schoolProfileId,
			deletedAt: null,
			status: "PAID",
			payerType: input.payer === "student" ? "STUDENT" : "STAFF",
			...(input.amount !== undefined ? { amount: input.amount } : {}),
			paymentDate: input.date
				? lagosDayRange(input.date)
				: {
						gte: new Date(Date.now() - correctionLookbackDays * 86_400_000),
					},
			...(input.payer === "student"
				? {
						student: {
							schoolProfileId,
							deletedAt: null,
							AND: nameFilter.map((contains) => ({
								OR: [
									{ name: { contains, mode: "insensitive" as const } },
									{ surname: { contains, mode: "insensitive" as const } },
									{ otherName: { contains, mode: "insensitive" as const } },
								],
							})),
						},
					}
				: {
						staffProfile: {
							schoolProfileId,
							deletedAt: null,
							AND: nameFilter.map((contains) => ({
								name: { contains, mode: "insensitive" as const },
							})),
						},
					}),
		},
		select: {
			id: true,
			amount: true,
			paymentDate: true,
			method: true,
			reference: true,
			collectedSessionTermId: true,
			collectedSessionTerm: {
				select: { title: true, session: { select: { title: true } } },
			},
			student: { select: { name: true, surname: true, otherName: true } },
			staffProfile: { select: { name: true } },
			allocations: {
				where: { deletedAt: null },
				select: {
					amount: true,
					charge: {
						select: {
							title: true,
							amount: true,
							amountPaid: true,
							status: true,
						},
					},
				},
				take: 3,
			},
		},
		orderBy: [{ paymentDate: "desc" }, { id: "asc" }],
		take: correctionMatchLimit,
	});
	const termIds = [
		...new Set(
			payments.flatMap((payment) =>
				payment.collectedSessionTermId ? [payment.collectedSessionTermId] : [],
			),
		),
	];
	const closed = termIds.length
		? await ctx.db.financeTermLedgerClose.findMany({
				where: {
					schoolProfileId,
					sessionTermId: { in: termIds },
					status: "CLOSED",
					deletedAt: null,
				},
				select: { sessionTermId: true },
			})
		: [];
	const closedTerms = new Set(closed.map((row) => row.sessionTermId));
	return payments.map((payment) => {
		const [allocation, ...others] = payment.allocations;
		const charge = allocation?.charge;
		const correctable = Boolean(
			allocation &&
				!others.length &&
				charge &&
				charge.status !== "CANCELLED" &&
				charge.status !== "WAIVED",
		);
		const term = payment.collectedSessionTerm;
		return {
			id: payment.id,
			name: payment.student
				? formatStudentName(payment.student, ctx.profile.studentNameFormat)
				: (payment.staffProfile?.name ?? input.name),
			amount: Number(payment.amount),
			date: lagosDate(payment.paymentDate),
			method: payment.method,
			reference: payment.reference,
			purpose:
				[
					...new Set(
						payment.allocations.flatMap((row) =>
							row.charge.title ? [row.charge.title] : [],
						),
					),
				].join(", ") || null,
			term: term
				? [term.session?.title, term.title].filter(Boolean).join(" · ")
				: null,
			ledgerClosed: Boolean(
				payment.collectedSessionTermId &&
					closedTerms.has(payment.collectedSessionTermId),
			),
			canCorrect: correctable,
			maxAmount:
				correctable && charge && allocation
					? (cents(charge.amount) -
							cents(charge.amountPaid ?? 0) +
							cents(allocation.amount)) /
						100
					: null,
		};
	});
}

export type PaymentCorrectionResult = {
	message: string;
	description: string;
	amount: number;
	change: "reverse" | "correct";
	reversedPaymentId: string;
	paymentIds?: string[];
	original: { amount: number; date: string };
	corrected?: { amount: number; date: string };
};

/**
 * Reverse, or reverse and repost, one payment from a reviewed correction
 * draft. Call inside the proposal transaction after the proposal is locked.
 */
export async function applyPaymentCorrectionInTransaction(
	ctx: TRPCContext,
	tx: Tx,
	schoolProfileId: string,
	cardValue: unknown,
	selectionValue: unknown,
): Promise<PaymentCorrectionResult> {
	// Parsed here so callers with looser compiler settings stay type-safe.
	const card = parseAccountActionCard(cardValue);
	const selection = paymentCorrectionSubmission.safeParse(selectionValue);
	if (card?.action !== "payment_correction" || !selection.success)
		throw new TRPCError({ code: "BAD_REQUEST" });
	return correct(ctx, tx, schoolProfileId, card, selection.data);
}

async function correct(
	ctx: TRPCContext,
	tx: Tx,
	schoolProfileId: string,
	card: Card,
	selection: z.output<typeof paymentCorrectionSubmission>,
): Promise<PaymentCorrectionResult> {
	const shown = card.matches.find((match) => match.id === selection.paymentId);
	if (!shown)
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Choose one of the payments shown in the review.",
		});
	const reason = selection.reason?.trim();
	if (selection.change === "reverse" && !reason)
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Give a reason for cancelling this payment.",
		});

	// Serialize every correction of this payment, from any draft or the dashboard.
	await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "FinancePayment"
		WHERE "schoolProfileId" = ${schoolProfileId} AND "id" = ${shown.id} FOR UPDATE`);
	const payment = await tx.financePayment.findFirst({
		where: {
			id: shown.id,
			schoolProfileId,
			deletedAt: null,
			payerType: card.payer === "student" ? "STUDENT" : "STAFF",
		},
		select: {
			id: true,
			status: true,
			amount: true,
			paymentDate: true,
			method: true,
			reference: true,
			receivedById: true,
			collectedSessionTermId: true,
			collectedSchoolSessionId: true,
			allocations: {
				where: { deletedAt: null },
				select: { chargeId: true },
			},
		},
	});
	const original = payment && {
		amount: Number(payment.amount),
		date: lagosDate(payment.paymentDate),
	};
	if (
		!payment ||
		!original ||
		payment.status !== "PAID" ||
		cents(original.amount) !== cents(shown.amount) ||
		original.date !== shown.date
	)
		throw new TRPCError({
			code: "CONFLICT",
			message:
				"This payment was already reversed or changed. Ask for a new review.",
		});
	await assertTermLedgerWritable(tx, {
		schoolProfileId,
		termId: payment.collectedSessionTermId,
	});

	let corrected: { amount: number; date: string } | undefined;
	let chargeId: string | undefined;
	if (selection.change === "correct") {
		corrected = {
			amount: selection.amount ?? original.amount,
			date: selection.date ?? original.date,
		};
		if (
			cents(corrected.amount) === cents(original.amount) &&
			corrected.date === original.date
		)
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: "Enter the corrected amount or date.",
			});
		const [allocation, ...others] = payment.allocations;
		if (!allocation || others.length)
			throw new TRPCError({
				code: "BAD_REQUEST",
				message:
					"This payment covers several fees. Cancel it and record the right payments instead.",
			});
		chargeId = allocation.chargeId;
		await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "FinanceCharge"
			WHERE "schoolProfileId" = ${schoolProfileId} AND "id" = ${chargeId} FOR UPDATE`);
	}

	const person = shown.name;
	const description = describeCorrection({
		change: selection.change,
		person,
		original,
		corrected,
	});
	await reverseFinancePaymentInTransaction(ctx, tx, {
		paymentId: payment.id,
		note: `Assistant ${selection.change === "reverse" ? "reversal" : "correction"}: ${reason || description}`,
	});
	if (!corrected || !chargeId)
		return {
			message: "Payment reversed",
			description: reason ? `${description}: ${reason}` : description,
			amount: original.amount,
			change: "reverse",
			reversedPaymentId: payment.id,
			original,
		};

	const repost = await recordFinancePaymentInTransaction(ctx, tx, {
		chargeId,
		amount: corrected.amount,
		paymentDate:
			corrected.date === original.date
				? payment.paymentDate
				: new Date(`${corrected.date}T12:00:00+01:00`),
		method: payment.method,
		reference: payment.reference,
		note: `Correction of payment ${payment.reference || payment.id}`,
		receivedById: payment.receivedById,
		collectedTermId: payment.collectedSessionTermId,
		collectedSessionId: payment.collectedSchoolSessionId,
	});
	if (card.payer === "student")
		await recordStudentPaymentReceivedActivity(ctx, tx, [repost.paymentId]);
	return {
		message: "Payment corrected",
		description: reason ? `${description}: ${reason}` : description,
		amount: corrected.amount,
		change: "correct",
		reversedPaymentId: payment.id,
		paymentIds: [repost.paymentId],
		original,
		corrected,
	};
}
