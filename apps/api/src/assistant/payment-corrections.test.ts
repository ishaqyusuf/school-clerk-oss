import { expect, test } from "bun:test";
import {
	accountActionSubmission,
	moneyDraftToolNames,
	parseAccountActionCard,
	paymentCorrectionDraft,
} from "@school-clerk/ai/contracts";
import {
	describeCorrection,
	lagosDate,
	lagosDayRange,
} from "./payment-corrections";

test("correction drafts normalize stated money and dates", () => {
	expect(
		paymentCorrectionDraft.parse({
			payer: "student",
			name: "Islah",
			amount: "2,000",
			change: "correct",
			newAmount: "20,000",
		}),
	).toMatchObject({ amount: 2_000, newAmount: 20_000 });
	expect(
		paymentCorrectionDraft.safeParse({
			payer: "parent",
			name: "Islah",
			change: "reverse",
		}).success,
	).toBe(false);
	expect(moneyDraftToolNames.payment_correction).toBe(
		"preparePaymentCorrection",
	);
});

test("correction cards and submissions round-trip", () => {
	const card = parseAccountActionCard({
		action: "payment_correction",
		payer: "staff",
		name: "Aisha",
		change: "correct",
		newDate: "2026-11-14",
		matches: [
			{
				id: "pay_1",
				name: "Aisha Musa",
				amount: 50_000,
				date: "2026-11-12",
				ledgerClosed: false,
				canCorrect: true,
				maxAmount: 60_000,
			},
		],
	});
	expect(card?.action).toBe("payment_correction");
	expect(
		accountActionSubmission.safeParse({
			action: "payment_correction",
			paymentId: "pay_1",
			change: "correct",
			date: "2026-02-30",
		}).success,
	).toBe(false);
});

test("Lagos calendar days bound the search", () => {
	const range = lagosDayRange("2026-09-15");
	expect(range.gte.toISOString()).toBe("2026-09-14T23:00:00.000Z");
	expect(range.lt.toISOString()).toBe("2026-09-15T23:00:00.000Z");
	expect(lagosDate(new Date("2026-09-14T23:30:00.000Z"))).toBe("2026-09-15");
});

test("audit descriptions show the original next to the change", () => {
	const original = { amount: 2_000, date: "2026-09-12" };
	expect(
		describeCorrection({
			change: "correct",
			person: "Islah Abdullahi",
			original,
			corrected: { amount: 20_000, date: "2026-09-14" },
		}),
	).toBe(
		"Corrected payment for Islah Abdullahi: ₦2,000.00 → ₦20,000.00, 2026-09-12 → 2026-09-14",
	);
	expect(
		describeCorrection({ change: "reverse", person: "Muhammad", original }),
	).toBe("Reversed ₦2,000.00 on 2026-09-12 for Muhammad");
});
