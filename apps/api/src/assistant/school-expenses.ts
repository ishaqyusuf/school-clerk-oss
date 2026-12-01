import type {
	AssistantAccountAction,
	expenseDraft,
	schoolExpenseSubmission,
} from "@school-clerk/ai/contracts";
import { Prisma } from "@school-clerk/db";
import { TRPCError } from "@trpc/server";
import type { z } from "zod";
import {
	recordFinancePurchaseInTransaction,
	requireFinanceReadAccess,
	requireFinanceWriteAccess,
} from "../db/queries/finance";
import type { TRPCContext } from "../trpc/init";
import type { AssistantActor } from "./actor";
import type { readPaymentEvidence } from "./payment-evidence";

/*
 * Assistant school expenses (ADR-0108). General spending that is not salary
 * is drafted as a reviewable card and, on approval, posted through the same
 * purchase service as Finance → Purchases/Services: a SCHOOL charge on an
 * expense (DEBIT) account, a FinancePurchase record, a payment and a ledger
 * entry, all inside the proposal transaction. Receipt fields are evidence.
 */

type Draft = z.output<typeof expenseDraft>;
export type SchoolExpenseCard = Extract<
	AssistantAccountAction,
	{ action: "school_expense" }
>;
type Selection = z.output<typeof schoolExpenseSubmission>;
/** The card fields approval reads; the rest is review-only. */
type PostedCard = {
	term?: string | null;
	receipt?: { fileName?: string | null } | null;
};
type Evidence = Awaited<ReturnType<typeof readPaymentEvidence>>;
type Tx = Omit<
	TRPCContext["db"],
	"$connect" | "$disconnect" | "$on" | "$transaction" | "$extends" | "$use"
>;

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
const bankMethods = ["Bank Transfer", "TRANSFER", "BANK_TRANSFER", "transfer"];

/** Accounts the dashboard's purchase flow defaults to for each category. */
export const defaultExpenseAccount = {
	purchase: "Purchases",
	service: "Services",
} as const;

export function todayInLagos(now = new Date()) {
	return lagosDay.format(now);
}

/** Normalized key shared with student transfer approvals. */
export function bankReferenceKey(reference: string) {
	const ref = reference.trim();
	const normalized = ref.replace(/[^a-z0-9]/gi, "").toLowerCase();
	return {
		ref,
		normalized,
		key: normalized.length >= 6 ? normalized : ref.toLowerCase(),
	};
}

function receiptAmount(value: string | null | undefined) {
	if (!value) return null;
	const amount = Number(value.replace(/[^0-9.]/g, ""));
	return Number.isFinite(amount) && amount > 0
		? Math.round(amount * 100) / 100
		: null;
}

function receiptDate(value: string | null | undefined) {
	return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

export function expenseReceiptFromEvidence(
	attachmentId: string,
	fileName: string | null,
	result: Evidence,
): NonNullable<SchoolExpenseCard["receipt"]> {
	if (!result.available || !("evidence" in result) || !result.evidence)
		return {
			attachmentId,
			fileName,
			available: false,
			reason: "reason" in result ? (result.reason ?? null) : null,
		};
	const evidence = result.evidence;
	return {
		attachmentId,
		fileName,
		available: true,
		amount: receiptAmount(evidence.amount),
		date: receiptDate(evidence.date),
		reference: evidence.reference?.trim().slice(0, 120) || null,
	};
}

/**
 * Build the review card. At most three small reads: debit accounts, the
 * workspace term label and its ledger close state. Stated values win over
 * receipt values; receipt values only fill gaps.
 */
export async function prepareSchoolExpenseCard(
	ctx: TRPCContext,
	actor: Pick<AssistantActor, "schoolId" | "termId">,
	input: Draft,
	receipt?: SchoolExpenseCard["receipt"],
): Promise<SchoolExpenseCard> {
	requireFinanceReadAccess(ctx);
	const category = input.category ?? "purchase";
	const [accounts, term, closed] = await Promise.all([
		ctx.db.financeStream.findMany({
			where: {
				schoolProfileId: actor.schoolId,
				deletedAt: null,
				accountType: "DEBIT",
			},
			select: { id: true, name: true },
			orderBy: [{ name: "asc" }, { id: "asc" }],
			take: 100,
		}),
		actor.termId
			? ctx.db.sessionTerm.findFirst({
					where: {
						id: actor.termId,
						schoolId: actor.schoolId,
						deletedAt: null,
					},
					select: { title: true, session: { select: { title: true } } },
				})
			: null,
		actor.termId
			? ctx.db.financeTermLedgerClose.findFirst({
					where: {
						schoolProfileId: actor.schoolId,
						sessionTermId: actor.termId,
						status: "CLOSED",
						deletedAt: null,
					},
					select: { id: true },
				})
			: null,
	]);
	const byName = (name?: string) => {
		if (!name) return undefined;
		const wanted = name.trim().toLowerCase();
		const matches = accounts.filter(
			(account) => account.name.trim().toLowerCase() === wanted,
		);
		return matches.length === 1 ? matches[0]?.id : undefined;
	};
	const accountId = input.account
		? byName(input.account)
		: byName(defaultExpenseAccount[category]);
	const read = receipt?.available ? receipt : undefined;
	const reference = input.reference ?? read?.reference ?? undefined;
	return {
		action: "school_expense",
		purpose: input.purpose,
		payee: input.payee,
		amount: input.amount ?? read?.amount ?? undefined,
		category,
		account: input.account,
		receiptAttachmentId: input.receiptAttachmentId,
		method:
			input.method ??
			(reference && read?.reference === reference
				? "Bank Transfer"
				: undefined),
		date: input.date ?? read?.date ?? todayInLagos(),
		reference,
		accountId,
		term: term
			? [term.session?.title, term.title].filter(Boolean).join(" · ")
			: null,
		ledgerClosed: Boolean(closed),
		...(receipt ? { receipt } : {}),
	};
}

/** Lock the bank reference and refuse one already on any recorded payment. */
export async function assertBankReferenceUnused(
	tx: Pick<Tx, "$executeRaw" | "$queryRaw">,
	schoolId: string,
	reference: string,
) {
	const { ref, normalized, key } = bankReferenceKey(reference);
	await tx.$executeRaw(
		Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`assistant-transfer:${schoolId}:${key}`}, 0))`,
	);
	const duplicate = await tx.$queryRaw<{ id: string }[]>(
		Prisma.sql`SELECT id FROM "FinancePayment"
			WHERE "schoolProfileId" = ${schoolId} AND status = 'PAID' AND "deletedAt" IS NULL
				AND method IN (${Prisma.join(bankMethods)})
				AND (lower(reference) = lower(${ref})
					${normalized.length >= 6 ? Prisma.sql`OR regexp_replace(lower(reference), '[^a-z0-9]', '', 'g') = ${normalized}` : Prisma.empty})
			LIMIT 1`,
	);
	if (duplicate.length)
		throw new TRPCError({
			code: "CONFLICT",
			message: "This bank transfer reference is already recorded.",
		});
}

export type SchoolExpenseResult = {
	message: string;
	description: string;
	amount: number;
	paymentIds: string[];
	purchaseId: string;
	expense: {
		purpose: string;
		payee: string | null;
		category: "purchase" | "service";
		account: string;
		date: string;
		method: string;
		reference: string | null;
		term: string | null;
		receiptFile: string | null;
	};
};

/** Post an approved expense inside the proposal transaction. */
export async function applySchoolExpenseInTransaction(
	ctx: TRPCContext,
	tx: Tx,
	workspace: { schoolId: string; termId: string; sessionId: string },
	card: PostedCard,
	selection: Selection,
): Promise<SchoolExpenseResult> {
	requireFinanceWriteAccess(ctx);
	const account = await tx.financeStream.findFirst({
		where: {
			id: selection.streamId,
			schoolProfileId: workspace.schoolId,
			accountType: "DEBIT",
			deletedAt: null,
		},
		select: { id: true, name: true },
	});
	if (!account)
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Choose an expense account to pay this from.",
		});
	const method = selection.method ?? "Cash";
	const reference = selection.reference?.trim() || undefined;
	if (method === "Bank Transfer") {
		if (!reference)
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: "Add the bank reference for this transfer.",
			});
		await assertBankReferenceUnused(tx, workspace.schoolId, reference);
	}
	const payee = selection.payee?.trim() || null;
	const posted = await recordFinancePurchaseInTransaction(ctx, tx, {
		id: null,
		kind: selection.category === "service" ? "SERVICE" : "PURCHASE",
		purpose: "SCHOOL_USE",
		streamId: account.id,
		streamName: null,
		payeeId: null,
		payeeName: payee,
		title: selection.purpose,
		description: null,
		quantity: 1,
		unitCost: selection.amount,
		totalCost: selection.amount,
		amountPaid: selection.amount,
		method,
		paymentDate: new Date(`${selection.date}T12:00:00+01:00`),
		receiptNumber: null,
		reference: reference ?? null,
		note: card.receipt?.fileName
			? `Receipt in Assistant chat: ${card.receipt.fileName}`
			: null,
		termId: workspace.termId,
		sessionId: workspace.sessionId,
	});
	if (!posted.paymentId)
		throw new TRPCError({
			code: "INTERNAL_SERVER_ERROR",
			message: "The expense payment was not recorded.",
		});
	const amountText = naira.format(selection.amount);
	return {
		message: "Expense recorded",
		description: `Recorded ${amountText} for ${selection.purpose}${payee ? ` (paid to ${payee})` : ""} from ${account.name}.`,
		amount: selection.amount,
		paymentIds: [posted.paymentId],
		purchaseId: posted.purchaseId,
		expense: {
			purpose: selection.purpose,
			payee,
			category: selection.category,
			account: account.name,
			date: selection.date,
			method,
			reference: reference ?? null,
			term: card.term ?? null,
			receiptFile: card.receipt?.fileName ?? null,
		},
	};
}
