import { describe, expect, test } from "bun:test";
import {
	accountActionSubmission,
	expenseDraft,
	parseAccountActionCard,
} from "@school-clerk/ai/contracts";
import type { TRPCContext } from "../trpc/init";

process.env.DATABASE_URL ??= "postgresql://test:test@127.0.0.1:5432/test";

const { canUseSchoolAiTool } = await import("@school-clerk/ai/tools");
const {
	bankReferenceKey,
	expenseReceiptFromEvidence,
	prepareSchoolExpenseCard,
	todayInLagos,
} = await import("./school-expenses");

function ctxWith(
	accounts: { id: string; name: string }[],
	closed = false,
): TRPCContext {
	return {
		currentUser: { id: "u1", role: "Accountant" },
		profile: { schoolId: "s1", termId: "t1", sessionId: "ss1" },
		db: {
			financeStream: { findMany: async () => accounts },
			sessionTerm: {
				findFirst: async () => ({
					title: "First Term",
					session: { title: "2026/2027" },
				}),
			},
			financeTermLedgerClose: {
				findFirst: async () => (closed ? { id: "close-1" } : null),
			},
		},
	} as unknown as TRPCContext;
}

const accounts = [
	{ id: "a-purchases", name: "Purchases" },
	{ id: "a-repairs", name: "Repairs & Maintenance" },
	{ id: "a-services", name: "Services" },
];
const actor = { schoolId: "s1", termId: "t1" };

describe("school expense draft", () => {
	test("parses spoken amounts and rejects unknown fields", () => {
		expect(
			expenseDraft.parse({ purpose: "Chalk and markers", amount: "4,500" }),
		).toMatchObject({ amount: 4500 });
		expect(
			expenseDraft.safeParse({ purpose: "Chalk", amount: 10, staffId: "x" })
				.success,
		).toBe(false);
	});

	test("defaults the account by category and the date to today", async () => {
		const card = await prepareSchoolExpenseCard(ctxWith(accounts), actor, {
			purpose: "Plumbing repair",
			amount: 12000,
			category: "service",
		});
		expect(card).toMatchObject({
			action: "school_expense",
			accountId: "a-services",
			date: todayInLagos(),
			term: "2026/2027 · First Term",
			ledgerClosed: false,
		});
		expect(parseAccountActionCard(card)).not.toBeNull();
	});

	test("a named account wins and an unknown one stays unchosen", async () => {
		const named = await prepareSchoolExpenseCard(ctxWith(accounts), actor, {
			purpose: "Plumbing repair",
			account: "repairs & maintenance",
		});
		expect(named.accountId).toBe("a-repairs");
		const unknown = await prepareSchoolExpenseCard(ctxWith(accounts), actor, {
			purpose: "Plumbing repair",
			account: "Petty cash",
		});
		expect(unknown.accountId).toBeUndefined();
	});

	test("receipt fields fill only what the user did not state", async () => {
		const receipt = expenseReceiptFromEvidence("file-1", "plumber.jpg", {
			available: true,
			evidence: {
				isBankReceipt: true,
				status: "successful",
				amount: "12,000.00",
				currency: "NGN",
				date: "2026-11-23",
				reference: "TRX-88213",
				sender: null,
				receivingInstitution: null,
			},
		});
		expect(receipt).toMatchObject({
			available: true,
			amount: 12000,
			date: "2026-11-23",
			reference: "TRX-88213",
		});
		const filled = await prepareSchoolExpenseCard(
			ctxWith(accounts),
			actor,
			{ purpose: "Plumbing repair", receiptAttachmentId: "file-1" },
			receipt,
		);
		expect(filled).toMatchObject({
			amount: 12000,
			date: "2026-11-23",
			reference: "TRX-88213",
			method: "Bank Transfer",
		});
		const stated = await prepareSchoolExpenseCard(
			ctxWith(accounts),
			actor,
			{ purpose: "Plumbing repair", amount: 15000, method: "Cash" },
			receipt,
		);
		expect(stated).toMatchObject({ amount: 15000, method: "Cash" });
	});

	test("an unreadable receipt keeps its reason and fills nothing", async () => {
		const receipt = expenseReceiptFromEvidence("file-2", null, {
			available: false,
			reason: "Receipt reading is not configured.",
		});
		expect(receipt).toEqual({
			attachmentId: "file-2",
			fileName: null,
			available: false,
			reason: "Receipt reading is not configured.",
		});
		const card = await prepareSchoolExpenseCard(
			ctxWith(accounts),
			actor,
			{ purpose: "Fuel" },
			receipt,
		);
		expect(card.amount).toBeUndefined();
		expect(card.reference).toBeUndefined();
	});

	test("shows a closed ledger on the card", async () => {
		const card = await prepareSchoolExpenseCard(
			ctxWith(accounts, true),
			actor,
			{
				purpose: "Brooms",
				amount: 3000,
			},
		);
		expect(card.ledgerClosed).toBe(true);
	});

	test("submission requires an account, a date and a positive amount", () => {
		const base = {
			action: "school_expense",
			purpose: "Chalk",
			amount: 4500,
			category: "purchase",
			streamId: "a-purchases",
			date: "2026-11-30",
		};
		expect(accountActionSubmission.safeParse(base).success).toBe(true);
		for (const broken of [
			{ ...base, streamId: undefined },
			{ ...base, date: undefined },
			{ ...base, amount: 0 },
		])
			expect(accountActionSubmission.safeParse(broken).success).toBe(false);
	});

	test("bank references normalize like student transfer approvals", () => {
		expect(bankReferenceKey(" TRX-88213 ").key).toBe("trx88213");
		expect(bankReferenceKey("trx 88213").key).toBe("trx88213");
		expect(bankReferenceKey("A-1").key).toBe("a-1");
	});
});

describe("school expense access", () => {
	const access = {
		status: "configured",
		config: null,
		effectiveModules: ["AI_ASSISTANT", "BILLING_FINANCE"],
		issues: [],
	} as Parameters<typeof canUseSchoolAiTool>[1];
	test("only finance roles get the tool", () => {
		for (const role of ["Admin", "Accountant"])
			expect(
				canUseSchoolAiTool(
					"prepareSchoolExpense",
					access,
					["finance.write"],
					role,
				),
			).toBe(true);
		for (const role of ["Registrar", "Teacher", "Staff"])
			expect(
				canUseSchoolAiTool(
					"prepareSchoolExpense",
					access,
					["finance.write"],
					role,
				),
			).toBe(false);
	});
});
