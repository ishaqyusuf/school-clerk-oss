import { beforeEach, describe, expect, test } from "bun:test";
import type { GuardianDeliveryOutcome } from "./guardian-messages";
import {
	type GuardianMessagesCard,
	guardianMessageBatchLimit,
	guardianMessagesCard,
	maskEmail,
} from "@school-clerk/ai/contracts";

process.env.DATABASE_URL ??=
	"postgresql://postgres:postgres@127.0.0.1:55432/school_clerk";

const actor = {
	schoolId: "school-1",
	userId: "user-1",
	userName: "Finance Officer",
	sessionId: "session-1",
	termId: "term-1",
	availableTools: ["prepareGuardianMessages"],
};

const {
	composeMessage,
	dedupeKey,
	emailTransport,
	guardianTransports,
	partitionForSend,
	planMessages,
	rateLimitError,
	sendGuardianMessages,
} = await import("./guardian-messages");

const day = "2026-11-30";
const target = (id: string, name: string, amount = 25_000) => ({
	studentId: id,
	studentName: name,
	classroom: "JSS 1A",
	amount,
	fees: ["Tuition"],
});
const contact = (
	guardianId: string,
	guardianName: string,
	email: string | null,
) => ({ guardianId, guardianName, relation: "Father", email });

describe("planning a batch", () => {
	test("skips students without guardians and guardians without email", () => {
		const plan = planMessages({
			kind: "fee_reminder",
			school: "Daarul Hadith",
			term: "First Term",
			note: null,
			day,
			targets: [
				target("s-aisha", "Aisha Bello"),
				target("s-musa", "Musa Sani"),
				target("s-bilal", "Bilal Umar"),
			],
			guardians: new Map([
				["s-aisha", [contact("g-bello", "Mr Bello", "bello@ishaq.qa.test")]],
				["s-musa", [contact("g-sani", "Mrs Sani", null)]],
			]),
			sentKeys: new Set(),
		});
		expect(plan.messages.map((m) => m.studentName)).toEqual(["Aisha Bello"]);
		expect(plan.messages[0]?.address).toBe("b•••@ishaq.qa.test");
		expect(plan.messages[0]?.body).toContain("₦25,000");
		expect(plan.skipped.map((s) => [s.studentName, s.reason])).toEqual([
			["Musa Sani", "no_contact"],
			["Bilal Umar", "no_guardian"],
		]);
	});

	test("marks a reminder already sent today as skipped", () => {
		const key = dedupeKey({
			kind: "fee_reminder",
			guardianId: "g-bello",
			studentId: "s-aisha",
			day,
		});
		const plan = planMessages({
			kind: "fee_reminder",
			school: "Daarul Hadith",
			term: null,
			note: null,
			day,
			targets: [target("s-aisha", "Aisha Bello")],
			guardians: new Map([
				["s-aisha", [contact("g-bello", "Mr Bello", "bello@ishaq.qa.test")]],
			]),
			sentKeys: new Set([key]),
		});
		expect(plan.messages).toHaveLength(0);
		expect(plan.skipped[0]?.reason).toBe("already_sent");
	});

	test("reminders key by day, receipts by payment", () => {
		const base = { guardianId: "g", studentId: "s", paymentId: "p" };
		expect(dedupeKey({ ...base, kind: "fee_reminder", day })).not.toBe(
			dedupeKey({ ...base, kind: "fee_reminder", day: "2026-12-01" }),
		);
		expect(dedupeKey({ ...base, kind: "payment_receipt", day })).toBe(
			dedupeKey({ ...base, kind: "payment_receipt", day: "2027-01-01" }),
		);
	});

	test("receipts carry payment details and the operator note", () => {
		const { subject, body } = composeMessage({
			kind: "payment_receipt",
			guardianName: "Mr Bello",
			school: "Daarul Hadith",
			term: null,
			note: "Thank you for paying early.",
			target: {
				...target("s-aisha", "Aisha Bello", 40_000),
				payment: {
					id: "p-1",
					paidAt: "2026-11-29",
					method: "Transfer",
					reference: "TRF-881",
				},
			},
		});
		expect(subject).toBe("Payment received for Aisha Bello · Daarul Hadith");
		expect(body).toContain("Amount: ₦40,000");
		expect(body).toContain("Reference: TRF-881");
		expect(body).toContain("Thank you for paying early.");
	});

	test("masks addresses", () => {
		expect(maskEmail("aminu@mail.com")).toBe("a•••@mail.com");
	});
});

describe("rate limits", () => {
	test("caps a batch and the hourly volume", () => {
		expect(rateLimitError(0, guardianMessageBatchLimit + 1)).toContain(
			"at most",
		);
		expect(rateLimitError(190, 20)).toContain("an hour");
		expect(rateLimitError(10, 20)).toBeNull();
	});
});

describe("channels", () => {
	test("SMS and WhatsApp are a disabled seam", () => {
		expect(guardianTransports.sms.available).toBe(false);
		expect(guardianTransports.sms.deliver).toBeUndefined();
		expect(guardianTransports.whatsapp.available).toBe(false);
	});

	test("email outside production is a dry run, and .test addresses need a QA route", async () => {
		const previous = process.env.EMAIL_QA_DOMAIN_ROUTES;
		process.env.EMAIL_QA_DOMAIN_ROUTES = "";
		const message = { subject: "s", body: "b", schoolName: "School" };
		expect(
			await emailTransport.deliver?.({ ...message, to: "parent@example.com" }),
		).toEqual({ status: "dry_run", transport: "console" });
		expect(
			(await emailTransport.deliver?.({ ...message, to: "p@ishaq.qa.test" }))
				?.status,
		).toBe("failed");
		process.env.EMAIL_QA_DOMAIN_ROUTES = previous;
	});
});

/* ------------------------------------------------------------------ */
/* Approval against an in-memory database.                             */
/* ------------------------------------------------------------------ */

function card(overrides: Partial<GuardianMessagesCard> = {}) {
	const plan = planMessages({
		kind: "fee_reminder",
		school: "Daarul Hadith",
		term: "First Term",
		note: null,
		day: "2026-11-30",
		targets: [target("s-aisha", "Aisha Bello"), target("s-musa", "Musa Sani")],
		guardians: new Map([
			["s-aisha", [contact("g-bello", "Mr Bello", "bello@ishaq.qa.test")]],
			["s-musa", [contact("g-sani", "Mrs Sani", "sani@ishaq.qa.test")]],
		]),
		sentKeys: new Set(),
	});
	return guardianMessagesCard.parse({
		action: "guardian_messages",
		kind: "fee_reminder",
		channel: "email",
		channels: [],
		school: "Daarul Hadith",
		term: "First Term",
		scope: { termId: "term-1", fee: null, feeType: null },
		note: null,
		messages: plan.messages,
		skipped: plan.skipped,
		unresolved: [],
		truncated: false,
		dryRun: true,
		...overrides,
	});
}

type Row = Record<string, unknown>;
function fakeDb(initial: {
	card: GuardianMessagesCard;
	guardians: Row[];
	due: Row[];
}) {
	const proposal: Row = {
		id: "draft-1",
		schoolProfileId: actor.schoolId,
		userId: actor.userId,
		toolName: "prepareGuardianMessages",
		conversationId: "conv-1",
		runId: "run-1",
		status: "pending",
		expiresAt: new Date(Date.now() + 3_600_000),
		payload: initial.card,
		result: null,
	};
	const deliveries: Row[] = [];
	const activities: Row[] = [];
	const executions: Row[] = [];
	const db = {
		proposal,
		deliveries,
		activities,
		guardians: initial.guardians,
		due: initial.due,
		$queryRaw: async (sql: { strings?: string[]; sql?: string }) =>
			String(sql.sql ?? sql.strings?.join("")).includes("FinanceCharge")
				? db.due
				: [],
		$executeRaw: async () => 0,
		$transaction: async (fn: (tx: unknown) => unknown) => fn(db),
		assistantActionProposal: {
			findFirst: async () => proposal,
			findFirstOrThrow: async () => proposal,
			update: async ({ data }: { data: Row }) => Object.assign(proposal, data),
		},
		studentGuardians: { findMany: async () => db.guardians },
		guardianMessageDelivery: {
			findMany: async ({ where }: { where: { dedupeKey: { in: string[] } } }) =>
				deliveries.filter((row) =>
					where.dedupeKey.in.includes(String(row.dedupeKey)),
				),
			count: async () =>
				deliveries.filter((row) => row.status !== "failed").length,
			createMany: async ({ data }: { data: Row[] }) => {
				for (const row of data) {
					if (deliveries.some((d) => d.dedupeKey === row.dedupeKey))
						throw new Error("unique violation");
					deliveries.push({ status: "queued", ...row });
				}
			},
			update: async ({ where, data }: { where: { id: string }; data: Row }) =>
				Object.assign(deliveries.find((row) => row.id === where.id) ?? {}, data),
		},
		assistantToolExecution: {
			create: async ({ data }: { data: Row }) => {
				const row = { id: `exec-${executions.length + 1}`, ...data };
				executions.push(row);
				return row;
			},
			updateMany: async () => ({ count: 1 }),
		},
		activity: {
			create: async ({ data }: { data: Row }) => activities.push(data),
		},
	};
	return db;
}

const guardianRow = (
	studentId: string,
	id: string,
	name: string,
	email: string | null,
) => ({
	studentId,
	relation: "Father",
	guardian: { id, name, user: email ? { email, deletedAt: null } : null },
});

function capture() {
	const sent: string[] = [];
	return {
		sent,
		deps: {
			resolveActor: async () => actor,
			hasAccess: async () => true,
			now: () => new Date("2026-11-30T09:00:00Z"),
			transports: {
				...guardianTransports,
				email: {
					...guardianTransports.email,
					deliver: async (message: { to: string }) => {
						sent.push(message.to);
						return {
							status: "dry_run",
							transport: "console",
						} as GuardianDeliveryOutcome;
					},
				},
			},
		},
	};
}

describe("approving a batch", () => {
	let db: ReturnType<typeof fakeDb>;
	beforeEach(() => {
		db = fakeDb({
			card: card(),
			guardians: [
				guardianRow("s-aisha", "g-bello", "Mr Bello", "bello@ishaq.qa.test"),
				guardianRow("s-musa", "g-sani", "Mrs Sani", "sani@ishaq.qa.test"),
			],
			due: [
				{ sid: "s-aisha", due: 25_000, fees: ["Tuition"] },
				{ sid: "s-musa", due: 10_000, fees: ["Tuition"] },
			],
		});
	});
	const ctx = () =>
		({ db, profile: {} }) as unknown as Parameters<
			typeof sendGuardianMessages
		>[0];

	test("nothing is delivered until approval, then each message goes once with an audit entry", async () => {
		const { sent, deps } = capture();
		expect(sent).toHaveLength(0);
		const result = await sendGuardianMessages(
			ctx(),
			{ draftId: "draft-1", exclude: [] },
			deps,
		);
		expect(sent).toEqual(["bello@ishaq.qa.test", "sani@ishaq.qa.test"]);
		expect(result.dryRun).toBe(2);
		expect(db.proposal.status).toBe("completed");
		expect(db.activities).toHaveLength(1);
		expect(String(db.activities[0]?.title)).toContain("fee reminder");
		expect(db.deliveries.map((row) => row.status)).toEqual([
			"dry_run",
			"dry_run",
		]);
		// The live balance replaces the drafted one.
		expect(sent).toHaveLength(2);
	});

	test("approving twice returns the saved result without sending again", async () => {
		const { sent, deps } = capture();
		await sendGuardianMessages(ctx(), { draftId: "draft-1", exclude: [] }, deps);
		const again = await sendGuardianMessages(
			ctx(),
			{ draftId: "draft-1", exclude: [] },
			deps,
		);
		expect(sent).toHaveLength(2);
		expect(again.dryRun).toBe(2);
		expect(db.activities).toHaveLength(1);
	});

	test("a second draft for the same reminder on the same day is deduplicated", async () => {
		const first = capture();
		await sendGuardianMessages(
			ctx(),
			{ draftId: "draft-1", exclude: [] },
			first.deps,
		);
		Object.assign(db.proposal, { status: "pending", result: null });
		const second = capture();
		const result = await sendGuardianMessages(
			ctx(),
			{ draftId: "draft-1", exclude: [] },
			second.deps,
		);
		expect(second.sent).toHaveLength(0);
		expect(result.skipped).toBe(2);
		expect(result.deliveries.every((row) => row.reason === "Already sent")).toBe(
			true,
		);
	});

	test("guardians who lost their email, settled balances and excluded rows are skipped", async () => {
		db.guardians = [
			guardianRow("s-aisha", "g-bello", "Mr Bello", null),
			guardianRow("s-musa", "g-sani", "Mrs Sani", "sani@ishaq.qa.test"),
		];
		db.due = [];
		const { sent, deps } = capture();
		const result = await sendGuardianMessages(
			ctx(),
			{ draftId: "draft-1", exclude: [] },
			deps,
		);
		expect(sent).toHaveLength(0);
		expect(result.deliveries.map((row) => row.reason)).toEqual([
			"No email on file",
			"Balance already settled",
		]);
	});

	test("an excluded recipient is not messaged", async () => {
		const key = db.proposal.payload as GuardianMessagesCard;
		const { sent, deps } = capture();
		await sendGuardianMessages(
			ctx(),
			{ draftId: "draft-1", exclude: [key.messages[0]?.key ?? ""] },
			deps,
		);
		expect(sent).toEqual(["sani@ishaq.qa.test"]);
	});

	test("a failed delivery releases its key for a later retry", async () => {
		const { deps } = capture();
		deps.transports.email.deliver = async () => ({
			status: "failed" as const,
			transport: "provider" as const,
			error: "Provider rejected",
		});
		const result = await sendGuardianMessages(
			ctx(),
			{ draftId: "draft-1", exclude: [] },
			deps,
		);
		expect(result.failed).toBe(2);
		expect(
			db.deliveries.every((row) => String(row.dedupeKey).includes(":failed:")),
		).toBe(true);
	});

	test("an expired draft or a disconnected channel cannot send", async () => {
		const { sent, deps } = capture();
		db.proposal.expiresAt = new Date("2026-11-29T00:00:00Z");
		await expect(
			sendGuardianMessages(ctx(), { draftId: "draft-1", exclude: [] }, deps),
		).rejects.toThrow("expired");
		db.proposal.expiresAt = new Date(Date.now() + 3_600_000);
		db.proposal.payload = card({ channel: "sms" });
		await expect(
			sendGuardianMessages(ctx(), { draftId: "draft-1", exclude: [] }, deps),
		).rejects.toThrow("not connected");
		expect(sent).toHaveLength(0);
	});

	test("the hourly limit blocks a batch before anything is sent", async () => {
		for (let i = 0; i < 199; i += 1)
			db.deliveries.push({ dedupeKey: `old-${i}`, status: "sent" });
		const { sent, deps } = capture();
		await expect(
			sendGuardianMessages(ctx(), { draftId: "draft-1", exclude: [] }, deps),
		).rejects.toThrow("an hour");
		expect(sent).toHaveLength(0);
		expect(db.proposal.status).toBe("pending");
	});
});

describe("partitionForSend", () => {
	test("uses the live balance in the message", () => {
		const draft = card();
		const plan = partitionForSend({
			kind: "fee_reminder",
			card: draft,
			day: "2026-11-30",
			exclude: new Set(),
			liveContacts: new Map([
				["g-bello:s-aisha", contact("g-bello", "Mr Bello", "bello@ishaq.qa.test")],
			]),
			liveDue: new Map([["s-aisha", { amount: 5_000, fees: ["Tuition"] }]]),
			takenKeys: new Set(),
		});
		expect(plan.send).toHaveLength(1);
		expect(plan.send[0]?.body).toContain("₦5,000");
		expect(plan.skipped.map((row) => row.reason)).toEqual(["no_contact"]);
	});
});
