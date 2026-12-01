import { expect, test } from "bun:test";
import { prisma } from "@school-clerk/db";
import { claimRun, createConversation } from "@school-clerk/db/assistant";
import type { TRPCContext } from "../trpc/init";
import { completeAccountAction } from "./account-actions";
import { resolveAssistantActor } from "./actor";
import { buildAssistantTools } from "./tools";

const enabled = process.env.ASSISTANT_DB_TEST === "1";

type ExpenseDraft = {
	data: {
		draftId: string;
		card: {
			action: "school_expense";
			accountId?: string;
			date?: string;
			term?: string | null;
			ledgerClosed?: boolean;
		};
	};
};

test.skipIf(!enabled)(
	"local database: assistant school expenses post to the ledger safely",
	async () => {
		const host = new URL(required(process.env.DATABASE_URL)).hostname;
		if (!["localhost", "127.0.0.1", "::1"].includes(host))
			throw new Error("Assistant integration tests require a local database");
		const prefix = `assistant-expense-${crypto.randomUUID()}`;
		const account = await prisma.saasAccount.create({
			data: { name: prefix, email: `${prefix}@example.invalid` },
		});
		const school = await prisma.schoolProfile.create({
			data: {
				name: prefix,
				slug: prefix,
				subDomain: prefix,
				accountId: account.id,
			},
		});
		const schoolId = school.id;
		const user = await prisma.user.create({
			data: {
				name: "QA Bursar",
				email: `${prefix}@example.invalid`,
				role: "Admin",
				saasAccountId: account.id,
			},
		});
		try {
			const modules = ["AI_ASSISTANT", "BILLING_FINANCE"] as const;
			await prisma.schoolModuleConfiguration.create({
				data: {
					schoolProfileId: schoolId,
					version: 1,
					enabledModules: [...modules],
					entitledModules: [...modules],
				},
			});
			await prisma.schoolAssistantConfig.create({
				data: { schoolProfileId: schoolId, enabled: true },
			});
			const login = await prisma.session.create({
				data: {
					userId: user.id,
					token: crypto.randomUUID(),
					expiresAt: new Date(Date.now() + 600_000),
				},
			});
			const schoolSession = await prisma.schoolSession.create({
				data: { schoolId, title: "2026/2027" },
			});
			const term = await prisma.sessionTerm.create({
				data: {
					schoolId,
					sessionId: schoolSession.id,
					title: "First Term",
					startDate: new Date("2026-09-01"),
				},
			});
			const ctx = {
				db: prisma,
				currentUser: {
					id: user.id,
					role: "Admin",
					name: "QA Bursar",
					email: user.email,
				},
				profile: {
					schoolId,
					authSessionId: login.id,
					sessionId: schoolSession.id,
					termId: term.id,
				},
			} as TRPCContext;
			const actor = await resolveAssistantActor(ctx);
			expect(actor.availableTools).toContain("prepareSchoolExpense");
			const chat = await createConversation(prisma, actor);
			const run = await claimRun(prisma, actor, {
				conversationId: chat.id,
				requestId: crypto.randomUUID(),
				text: "Record spending",
				fingerprint: crypto.randomUUID(),
				provider: "domain",
				model: "test",
				concurrentRunLimit: 5,
				dailyRequestLimit: 1_000,
				dailyTokenLimit: 10_000_000,
			});
			const tools = (await buildAssistantTools(ctx, actor, run.run.id, chat.id))
				.tools;
			let call = 0;
			const prepare = async (input: unknown) =>
				(await required(required(tools.prepareSchoolExpense).execute)(input, {
					toolCallId: `expense-${call++}`,
					messages: [],
				})) as ExpenseDraft;

			const [purchases, repairs, fees] = await Promise.all(
				(
					[
						["Purchases", "DEBIT"],
						["Repairs & Maintenance", "DEBIT"],
						["School Fees", "CREDIT"],
					] as const
				).map(([name, accountType]) =>
					prisma.financeStream.create({
						data: {
							schoolProfileId: schoolId,
							name,
							slug: `${prefix}-${name.toLowerCase().replace(/\W+/g, "-")}`,
							accountType,
						},
					}),
				),
			);

			// 1. Cash purchase: defaults to the Purchases account and posts once.
			const chalk = await prepare({
				purpose: "Chalk and markers",
				amount: "4,500",
				category: "purchase",
			});
			expect(chalk.data.card).toMatchObject({
				action: "school_expense",
				accountId: required(purchases).id,
				term: "2026/2027 · First Term",
				ledgerClosed: false,
			});
			expect(chalk.data.card.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			const chalkSelection = {
				action: "school_expense" as const,
				purpose: "Chalk and markers",
				amount: 4_500,
				category: "purchase" as const,
				streamId: required(purchases).id,
				date: "2026-11-30",
				method: "Cash" as const,
			};
			await expect(
				completeAccountAction(ctx, {
					draftId: chalk.data.draftId,
					selection: { ...chalkSelection, streamId: required(fees).id },
				}),
			).rejects.toThrow("Choose an expense account");
			const recorded = await completeAccountAction(ctx, {
				draftId: chalk.data.draftId,
				selection: chalkSelection,
			});
			expect(recorded).toMatchObject({
				message: "Expense recorded",
				amount: 4_500,
				expense: {
					purpose: "Chalk and markers",
					account: "Purchases",
					category: "purchase",
					date: "2026-11-30",
					term: "2026/2027 · First Term",
				},
			});
			const purchase = await prisma.financePurchase.findFirstOrThrow({
				where: { schoolProfileId: schoolId, title: "Chalk and markers" },
				include: { payment: true },
			});
			expect(purchase).toMatchObject({
				kind: "PURCHASE",
				status: "PAID",
				streamId: required(purchases).id,
				sessionTermId: term.id,
			});
			expect(Number(purchase.amountPaid)).toBe(4_500);
			expect(purchase.payment).toMatchObject({
				payerType: "SCHOOL",
				method: "Cash",
				collectedSessionTermId: term.id,
			});
			const ledger = await prisma.financeLedgerEntry.findMany({
				where: { schoolProfileId: schoolId, paymentId: purchase.paymentId },
			});
			expect(ledger).toHaveLength(1);
			expect(ledger[0]).toMatchObject({
				streamId: required(purchases).id,
				sourceType: "PAYMENT",
			});
			expect(Number(ledger[0]?.amount)).toBe(4_500);
			const audit = await prisma.activity.findFirst({
				where: {
					schoolProfileId: schoolId,
					type: "assistant_action_completed",
				},
				select: { title: true, description: true },
			});
			expect(audit).toMatchObject({ title: "Expense recorded" });
			expect(audit?.description).toContain("Chalk and markers");
			// Replay returns the saved receipt without posting again.
			expect(
				await completeAccountAction(ctx, {
					draftId: chalk.data.draftId,
					selection: chalkSelection,
				}),
			).toEqual(recorded);
			expect(
				await prisma.financePayment.count({
					where: { schoolProfileId: schoolId },
				}),
			).toBe(1);

			// 2. A service paid by bank transfer, then the same reference again.
			const plumber = await prepare({
				purpose: "Plumbing repair",
				payee: "Plumber",
				amount: 12_000,
				category: "service",
				account: "repairs & maintenance",
				method: "Bank Transfer",
				reference: "TRX-88213",
				date: "2026-11-23",
			});
			expect(plumber.data.card.accountId).toBe(required(repairs).id);
			const plumberSelection = {
				action: "school_expense" as const,
				purpose: "Plumbing repair",
				payee: "Plumber",
				amount: 12_000,
				category: "service" as const,
				streamId: required(repairs).id,
				date: "2026-11-23",
				method: "Bank Transfer" as const,
				reference: "TRX-88213",
			};
			expect(
				await completeAccountAction(ctx, {
					draftId: plumber.data.draftId,
					selection: plumberSelection,
				}),
			).toMatchObject({
				message: "Expense recorded",
				expense: { payee: "Plumber", reference: "TRX-88213" },
			});
			expect(
				await prisma.financePurchase.findFirstOrThrow({
					where: { schoolProfileId: schoolId, title: "Plumbing repair" },
					select: { kind: true, payee: { select: { name: true } } },
				}),
			).toMatchObject({ kind: "SERVICE", payee: { name: "Plumber" } });
			const again = await prepare({
				purpose: "Plumbing repair",
				amount: 12_000,
				category: "service",
			});
			await expect(
				completeAccountAction(ctx, {
					draftId: again.data.draftId,
					selection: { ...plumberSelection, reference: "trx 88213" },
				}),
			).rejects.toThrow("already recorded");
			expect(
				await prisma.financePurchase.count({
					where: { schoolProfileId: schoolId, title: "Plumbing repair" },
				}),
			).toBe(1);

			// 3. A closed term ledger is shown on the card and refused on approval.
			await prisma.financeTermLedgerClose.create({
				data: {
					schoolProfileId: schoolId,
					sessionTermId: term.id,
					schoolSessionId: schoolSession.id,
				},
			});
			const brooms = await prepare({
				purpose: "Brooms",
				amount: 3_000,
			});
			expect(brooms.data.card.ledgerClosed).toBe(true);
			await expect(
				completeAccountAction(ctx, {
					draftId: brooms.data.draftId,
					selection: {
						...chalkSelection,
						purpose: "Brooms",
						amount: 3_000,
					},
				}),
			).rejects.toThrow("ledger is closed");
			expect(
				await prisma.financePurchase.count({
					where: { schoolProfileId: schoolId },
				}),
			).toBe(2);
			expect(
				await prisma.assistantActionProposal.findUniqueOrThrow({
					where: { id: brooms.data.draftId },
					select: { status: true },
				}),
			).toEqual({ status: "pending" });
		} finally {
			await prisma.$transaction(async (tx) => {
				const where = { schoolProfileId: schoolId };
				await tx.assistantActionProposal.deleteMany({ where });
				await tx.assistantRunRequest.deleteMany({ where });
				await tx.assistantUsageReservation.deleteMany({ where });
				await tx.activity.deleteMany({ where });
				await tx.assistantConversation.deleteMany({ where });
				await tx.financeLedgerEntry.deleteMany({ where });
				await tx.financePurchase.deleteMany({ where });
				await tx.financePaymentAllocation.deleteMany({
					where: { payment: where },
				});
				await tx.financePayment.deleteMany({ where });
				await tx.financeCharge.deleteMany({ where });
				await tx.financePayee.deleteMany({ where });
				await tx.financeTermLedgerClose.deleteMany({ where });
				await tx.financeStream.deleteMany({ where });
				await tx.sessionTerm.deleteMany({ where: { schoolId } });
				await tx.schoolSession.deleteMany({ where: { schoolId } });
				await tx.schoolAssistantConfig.deleteMany({ where });
				await tx.schoolModuleConfiguration.deleteMany({ where });
				await tx.session.deleteMany({ where: { userId: user.id } });
				await tx.schoolProfile.delete({ where: { id: schoolId } });
				await tx.user.delete({ where: { id: user.id } });
				await tx.saasAccount.delete({ where: { id: account.id } });
			});
		}
	},
	60_000,
);

function required<T>(value: T | null | undefined): T {
	if (value == null) throw new Error("Required test fixture is missing");
	return value;
}
