import { expect, test } from "bun:test";
import { prisma } from "@school-clerk/db";
import { claimRun, createConversation } from "@school-clerk/db/assistant";
import { recordFinancePayment } from "../db/queries/finance";
import type { TRPCContext } from "../trpc/init";
import { completeAccountAction } from "./account-actions";
import { resolveAssistantActor } from "./actor";
import { decideProposal } from "./proposals";
import { buildAssistantTools } from "./tools";

const enabled = process.env.ASSISTANT_DB_TEST === "1";

type CorrectionDraft = {
	data: {
		draftId: string;
		card: {
			matches: {
				id: string;
				amount: number;
				date: string;
				ledgerClosed: boolean;
				canCorrect: boolean;
				maxAmount: number | null;
			}[];
		};
	};
};

test.skipIf(!enabled)(
	"local database: assistant payment corrections reverse and repost safely",
	async () => {
		const host = new URL(required(process.env.DATABASE_URL)).hostname;
		if (!["localhost", "127.0.0.1", "::1"].includes(host))
			throw new Error("Assistant integration tests require a local database");
		const prefix = `assistant-correction-${crypto.randomUUID()}`;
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
			const modules = [
				"AI_ASSISTANT",
				"STAFF_MANAGEMENT",
				"BILLING_FINANCE",
				"STUDENT_MANAGEMENT",
			] as const;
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
			const [term, closedTerm] = await Promise.all(
				[
					["First Term", "2026-09-01"],
					["Third Term 2025/2026", "2026-04-01"],
				].map(([title, start]) =>
					prisma.sessionTerm.create({
						data: {
							schoolId,
							sessionId: schoolSession.id,
							title: required(title),
							startDate: new Date(required(start)),
						},
					}),
				),
			);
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
					termId: required(term).id,
				},
			} as TRPCContext;
			const actor = await resolveAssistantActor(ctx);
			expect(actor.availableTools).toContain("preparePaymentCorrection");
			const chat = await createConversation(prisma, actor);
			const run = await claimRun(prisma, actor, {
				conversationId: chat.id,
				requestId: crypto.randomUUID(),
				text: "Correct payments",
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
				(await required(required(tools.preparePaymentCorrection).execute)(
					input,
					{ toolCallId: `correction-${call++}`, messages: [] },
				)) as CorrectionDraft;

			const fees = await prisma.financeStream.create({
				data: {
					schoolProfileId: schoolId,
					name: "School Fees",
					slug: `${prefix}-fees`,
					accountType: "CREDIT",
				},
			});
			const payroll = await prisma.financeStream.create({
				data: {
					schoolProfileId: schoolId,
					name: "Salary",
					slug: `${prefix}-salary`,
					accountType: "DEBIT",
				},
			});
			const student = (name: string, surname: string) =>
				prisma.students.create({
					data: { schoolProfileId: schoolId, name, surname, gender: "Male" },
				});
			const islah = await student("Islah", "Abdullahi");
			const muhammad = await student("Muhammad", "Bello");
			const closedPayer = await student("Zaid", "Example");
			const staff = await prisma.staffProfile.create({
				data: { schoolProfileId: schoolId, name: "Aisha Musa" },
			});
			const charge = (data: {
				studentId?: string;
				staffProfileId?: string;
				amount: number;
				termId: string;
			}) =>
				prisma.financeCharge.create({
					data: {
						schoolProfileId: schoolId,
						studentId: data.studentId,
						staffProfileId: data.staffProfileId,
						streamId: data.staffProfileId ? payroll.id : fees.id,
						payerType: data.staffProfileId ? "STAFF" : "STUDENT",
						title: data.staffProfileId ? "Salary" : "Tuition",
						amount: data.amount,
						status: "PENDING",
						sessionTermId: data.termId,
						schoolSessionId: schoolSession.id,
					},
				});
			const islahFee = await charge({
				studentId: islah.id,
				amount: 47_000,
				termId: required(term).id,
			});
			const muhammadFee = await charge({
				studentId: muhammad.id,
				amount: 30_000,
				termId: required(term).id,
			});
			const closedFee = await charge({
				studentId: closedPayer.id,
				amount: 10_000,
				termId: required(closedTerm).id,
			});
			const salary = await charge({
				staffProfileId: staff.id,
				amount: 60_000,
				termId: required(term).id,
			});
			const pay = (
				chargeId: string,
				amount: number,
				day: string,
				extra: Record<string, string> = {},
			) =>
				recordFinancePayment(ctx, {
					chargeId,
					amount,
					paymentDate: new Date(`${day}T12:00:00+01:00`),
					method: "Cash",
					...extra,
				});
			const islahPayment = await pay(islahFee.id, 2_000, "2026-11-12", {
				method: "Bank Transfer",
				reference: "QA-CORR-0001",
			});
			const [dupA, dupB] = [
				await pay(muhammadFee.id, 10_000, "2026-11-15"),
				await pay(muhammadFee.id, 10_000, "2026-11-15", {
					method: "Bank Transfer",
					reference: "QA-CORR-4471",
				}),
			];
			const closedPayment = await pay(closedFee.id, 5_000, "2026-05-02", {
				collectedTermId: required(closedTerm).id,
				collectedSessionId: schoolSession.id,
			});
			const salaryPayment = await pay(salary.id, 50_000, "2026-11-12");
			await prisma.financeTermLedgerClose.create({
				data: {
					schoolProfileId: schoolId,
					sessionTermId: required(closedTerm).id,
					schoolSessionId: schoolSession.id,
				},
			});

			// Amount correction: "the 2,000 for Islah should have been 20,000".
			const islahDraft = await prepare({
				payer: "student",
				name: "Islah",
				amount: "2,000",
				change: "correct",
				newAmount: 20_000,
			});
			expect(islahDraft.data.card.matches).toMatchObject([
				{
					id: islahPayment.paymentId,
					amount: 2_000,
					date: "2026-11-12",
					ledgerClosed: false,
					canCorrect: true,
					maxAmount: 47_000,
				},
			]);
			// A second, independent draft for the same payment, prepared before
			// the first is approved.
			const staleDraft = await prepare({
				payer: "student",
				name: "Islah Abdullahi",
				date: "2026-11-12",
				change: "reverse",
				reason: "Duplicate",
			});
			expect(staleDraft.data.card.matches).toHaveLength(1);
			await expect(
				decideProposal(ctx, {
					proposalId: islahDraft.data.draftId,
					approve: true,
					requestId: crypto.randomUUID(),
				}),
			).rejects.toThrow("Open the action form");
			const islahApproval = {
				draftId: islahDraft.data.draftId,
				selection: {
					action: "payment_correction" as const,
					paymentId: islahPayment.paymentId,
					change: "correct" as const,
					amount: 20_000,
				},
			};
			// Too much for the fee: rolled back atomically.
			await expect(
				completeAccountAction(ctx, {
					...islahApproval,
					selection: { ...islahApproval.selection, amount: 48_000 },
				}),
			).rejects.toThrow("exceed the outstanding");
			expect(
				await prisma.financePayment.findUniqueOrThrow({
					where: { id: islahPayment.paymentId },
					select: { status: true },
				}),
			).toEqual({ status: "PAID" });
			const corrected = await completeAccountAction(ctx, islahApproval);
			expect(corrected).toMatchObject({
				message: "Payment corrected",
				change: "correct",
				amount: 20_000,
				original: { amount: 2_000, date: "2026-11-12" },
				corrected: { amount: 20_000, date: "2026-11-12" },
				reversedPaymentId: islahPayment.paymentId,
				receipt: { version: 1 },
			});
			const islahPayments = await prisma.financePayment.findMany({
				where: { schoolProfileId: schoolId, studentId: islah.id },
				select: {
					id: true,
					status: true,
					amount: true,
					method: true,
					reference: true,
					collectedSessionTermId: true,
				},
			});
			expect(
				islahPayments
					.map((row) => `${row.status} ${Number(row.amount)}`)
					.sort(),
			).toEqual(["CANCELLED 2000", "PAID 20000"]);
			expect(islahPayments.find((row) => row.status === "PAID")).toMatchObject({
				method: "Bank Transfer",
				reference: "QA-CORR-0001",
				collectedSessionTermId: required(term).id,
			});
			// The original entry is untouched; a reversal and a new entry exist.
			const islahLedger = await prisma.financeLedgerEntry.findMany({
				where: { schoolProfileId: schoolId, chargeId: islahFee.id },
				select: { direction: true, amount: true },
			});
			expect(
				islahLedger
					.map((row) => `${row.direction} ${Number(row.amount)}`)
					.sort(),
			).toEqual(["CREDIT 2000", "CREDIT 20000", "DEBIT 2000"]);
			expect(
				Number(
					(
						await prisma.financeCharge.findUniqueOrThrow({
							where: { id: islahFee.id },
						})
					).amountPaid,
				),
			).toBe(20_000);
			const audit = await prisma.activity.findMany({
				where: { schoolProfileId: schoolId },
				select: { type: true, description: true },
			});
			expect(audit.map((row) => row.type)).toEqual(
				expect.arrayContaining([
					"student_payment_reversed",
					"student_payment_received",
					"assistant_action_completed",
				]),
			);
			expect(
				audit.find((row) => row.type === "assistant_action_completed")
					?.description,
			).toContain("₦2,000.00 → ₦20,000.00");

			// Replay protection: the same approval returns the saved receipt, and
			// an independent stale draft cannot reverse the payment again.
			expect(await completeAccountAction(ctx, islahApproval)).toEqual(
				corrected,
			);
			await expect(
				completeAccountAction(ctx, {
					draftId: staleDraft.data.draftId,
					selection: {
						action: "payment_correction",
						paymentId: islahPayment.paymentId,
						change: "reverse",
						reason: "Duplicate",
					},
				}),
			).rejects.toThrow("already reversed or changed");
			expect(
				await prisma.financePayment.count({
					where: { studentId: islah.id, status: "PAID" },
				}),
			).toBe(1);

			// Reversal with an ambiguous match: the operator chooses one.
			const duplicate = await prepare({
				payer: "student",
				name: "Muhammad",
				amount: 10_000,
				date: "2026-11-15",
				change: "reverse",
				reason: "Duplicate entry",
			});
			expect(
				duplicate.data.card.matches.map((match) => match.id).sort(),
			).toEqual([dupA.paymentId, dupB.paymentId].sort());
			const reverse = {
				action: "payment_correction" as const,
				paymentId: dupB.paymentId,
				change: "reverse" as const,
			};
			await expect(
				completeAccountAction(ctx, {
					draftId: duplicate.data.draftId,
					selection: { ...reverse, paymentId: islahPayment.paymentId },
				}),
			).rejects.toThrow("payments shown in the review");
			await expect(
				completeAccountAction(ctx, {
					draftId: duplicate.data.draftId,
					selection: reverse,
				}),
			).rejects.toThrow("reason");
			expect(
				await completeAccountAction(ctx, {
					draftId: duplicate.data.draftId,
					selection: { ...reverse, reason: "Duplicate entry" },
				}),
			).toMatchObject({ message: "Payment reversed", amount: 10_000 });
			const muhammadPayments = await prisma.financePayment.findMany({
				where: { studentId: muhammad.id },
				select: { id: true, status: true },
			});
			expect(
				Object.fromEntries(muhammadPayments.map((row) => [row.id, row.status])),
			).toEqual({ [dupA.paymentId]: "PAID", [dupB.paymentId]: "CANCELLED" });
			expect(
				Number(
					(
						await prisma.financeCharge.findUniqueOrThrow({
							where: { id: muhammadFee.id },
						})
					).amountPaid,
				),
			).toBe(10_000);

			// Closed term ledger: shown, flagged and refused.
			const closed = await prepare({
				payer: "student",
				name: "Zaid",
				amount: 5_000,
				change: "correct",
				newAmount: 6_000,
			});
			expect(closed.data.card.matches).toMatchObject([
				{ id: closedPayment.paymentId, ledgerClosed: true },
			]);
			await expect(
				completeAccountAction(ctx, {
					draftId: closed.data.draftId,
					selection: {
						action: "payment_correction",
						paymentId: closedPayment.paymentId,
						change: "correct",
						amount: 6_000,
					},
				}),
			).rejects.toThrow("ledger is closed");
			expect(
				await prisma.financePayment.findUniqueOrThrow({
					where: { id: closedPayment.paymentId },
					select: { status: true },
				}),
			).toEqual({ status: "PAID" });

			// Staff salary date correction.
			const salaryDraft = await prepare({
				payer: "staff",
				name: "Aisha",
				date: "2026-11-12",
				change: "correct",
				newDate: "2026-11-14",
			});
			expect(
				await completeAccountAction(ctx, {
					draftId: salaryDraft.data.draftId,
					selection: {
						action: "payment_correction",
						paymentId: salaryPayment.paymentId,
						change: "correct",
						date: "2026-11-14",
					},
				}),
			).toMatchObject({
				original: { amount: 50_000, date: "2026-11-12" },
				corrected: { amount: 50_000, date: "2026-11-14" },
			});
			const reposted = await prisma.financePayment.findFirstOrThrow({
				where: { staffProfileId: staff.id, status: "PAID" },
				select: { paymentDate: true, amount: true },
			});
			expect(reposted.paymentDate.toISOString()).toBe(
				"2026-11-14T11:00:00.000Z",
			);
			expect(Number(reposted.amount)).toBe(50_000);
		} finally {
			await prisma.$transaction(async (tx) => {
				const where = { schoolProfileId: schoolId };
				await tx.assistantActionProposal.deleteMany({ where });
				await tx.assistantRunRequest.deleteMany({ where });
				await tx.assistantUsageReservation.deleteMany({ where });
				await tx.activity.deleteMany({ where });
				await tx.assistantConversation.deleteMany({ where });
				await tx.financeLedgerEntry.deleteMany({ where });
				await tx.financePaymentAllocation.deleteMany({
					where: { payment: where },
				});
				await tx.financePayment.deleteMany({ where });
				await tx.financeCharge.deleteMany({ where });
				await tx.financeTermLedgerClose.deleteMany({ where });
				await tx.financeStream.deleteMany({ where });
				await tx.staffProfile.deleteMany({ where });
				await tx.students.deleteMany({ where });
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
