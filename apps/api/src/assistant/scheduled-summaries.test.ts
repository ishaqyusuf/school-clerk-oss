import { describe, expect, test } from "bun:test";
import { MODULE_IDS } from "@school-clerk/utils/module-config";

process.env.DATABASE_URL ??= "postgresql://test:test@127.0.0.1:5432/test";

const {
	deliverSummary,
	isSummaryDue,
	renderSummaryEmail,
	renderSummaryNotification,
	resolveSummaryAccess,
	runDueSummaries,
	summaryPeriod,
	zonedClock,
} = await import("./scheduled-summaries");
const { lagosDayWindow } = await import("./collections-report");

const schoolId = "school";
const at = (iso: string) => new Date(iso);

type Delivery = {
	id: string;
	schoolProfileId: string;
	userId: string;
	kind: string;
	periodKey: string;
	status: string;
	preview?: boolean;
	content?: unknown;
	error?: string | null;
	emailStatus?: string | null;
	notificationId?: string | null;
};

function fakeDb(
	role: string,
	options: {
		allowedRoles?: string[];
		failContent?: () => boolean;
		paid?: number;
	} = {},
) {
	const deliveries: Delivery[] = [];
	const notifications: { title: string; body: string; userId: string }[] = [];
	const matches = (row: Delivery, where: Record<string, unknown>) =>
		Object.entries(where).every(([key, value]) =>
			value && typeof value === "object" && "not" in value
				? row[key as keyof Delivery] !== (value as { not: unknown }).not
				: row[key as keyof Delivery] === value,
		);
	const db = {
		user: {
			findFirst: async () => ({
				id: "user",
				name: "QA Owner",
				email: "owner@example.com",
				role,
				saasAccountId: "account",
			}),
		},
		schoolProfile: {
			findFirst: async () => ({
				id: schoolId,
				name: "Daarul Hadith",
				subDomain: "daarulhadith",
				studentNameFormat: null,
				institutionType: "K12",
				activeSessionTermId: "term",
				activeSessionTerm: { id: "term", sessionId: "session" },
				moduleConfiguration: {
					version: 1,
					revision: 0,
					enabledModules: [...MODULE_IDS],
					entitledModules: [...MODULE_IDS],
				},
			}),
		},
		schoolAssistantConfig: {
			findFirst: async () => ({
				id: "config",
				schoolProfileId: schoolId,
				enabled: true,
				allowedRoles: options.allowedRoles ?? [
					"Admin",
					"Registrar",
					"Accountant",
					"Teacher",
				],
				enabledCapabilities: null,
				disabledCapabilities: null,
			}),
		},
		financePayment: {
			groupBy: async () => {
				if (options.failContent?.()) throw new Error("ledger unavailable");
				return [
					{
						payerType: "STUDENT",
						_sum: { amount: options.paid ?? 245000 },
						_count: { _all: 11 },
					},
					{ payerType: "STAFF", _sum: { amount: 40000 }, _count: { _all: 1 } },
				];
			},
		},
		// Fee totals, then the three who-owes aggregates.
		$queryRaw: async (sql: { strings?: string[] }) => {
			const text = (sql.strings ?? []).join(" ");
			if (text.includes("GROUP BY c.title"))
				return [{ title: "Tuition", total: 185000 }];
			if (text.includes("COUNT(DISTINCT sid)"))
				return [
					{
						total: 699000,
						students: 211n,
						rows: 211n,
						charges: 300n,
						classes: 8n,
					},
				];
			if (text.includes("GROUP BY o.cid")) return [];
			return [
				{
					sid: "s1",
					cid: "c1",
					name: "Aisha",
					surname: "Bello",
					other_name: null,
					class_name: "Primary 2",
					department_name: null,
					total: 60000,
					fees: ["Tuition"],
				},
			];
		},
		sessionTerm: {
			findFirst: async () => ({
				id: "term",
				title: "First Term",
				sessionId: "session",
				startDate: null,
				session: { title: "2026/2027" },
			}),
		},
		classRoomDepartment: { findMany: async () => [] },
		studentTermForm: {
			groupBy: async () => [
				{ admissionType: "NEW_ADMISSION", _count: { _all: 2 } },
			],
			findMany: async () => [
				{
					student: { name: "Muhammad", surname: "Yusuf", otherName: null },
					classroomDepartment: {
						departmentName: "JSS 1",
						classRoom: { name: "JSS 1" },
					},
				},
			],
		},
		notificationContact: {
			findFirst: async () => ({ id: "contact" }),
			create: async () => ({ id: "contact" }),
			update: async () => ({ id: "contact" }),
		},
		notification: {
			create: async ({
				data,
			}: { data: { title: string; body: string; userId: string } }) => {
				notifications.push(data);
				return { id: `n${notifications.length}` };
			},
		},
		assistantSummaryDelivery: {
			findFirst: async ({ where }: { where: Record<string, unknown> }) =>
				deliveries.find((row) => matches(row, where)) ?? null,
			findFirstOrThrow: async ({
				where,
			}: { where: Record<string, unknown> }) => {
				const row = deliveries.find((item) => matches(item, where));
				if (!row) throw new Error("missing");
				return row;
			},
			// Mirrors @@unique([schoolProfileId, userId, kind, periodKey]).
			create: async ({ data }: { data: Omit<Delivery, "id"> }) => {
				if (
					deliveries.some(
						(row) =>
							row.schoolProfileId === data.schoolProfileId &&
							row.userId === data.userId &&
							row.kind === data.kind &&
							row.periodKey === data.periodKey,
					)
				)
					throw Object.assign(new Error("Unique"), { code: "P2002" });
				const row = { ...data, id: `d${deliveries.length + 1}` };
				deliveries.push(row);
				return row;
			},
			updateMany: async ({
				where,
				data,
			}: { where: Record<string, unknown>; data: Partial<Delivery> }) => {
				const rows = deliveries.filter((row) => matches(row, where));
				for (const row of rows) Object.assign(row, data);
				return { count: rows.length };
			},
			update: async ({
				where,
				data,
			}: { where: { id: string }; data: Partial<Delivery> }) => {
				const row = deliveries.find((item) => item.id === where.id);
				if (row) Object.assign(row, data);
				return row;
			},
		},
		assistantSummarySubscription: {
			findMany: async () => [subscription()],
		},
	};
	return { db: db as never, deliveries, notifications };
}

const subscription = (overrides: Record<string, unknown> = {}) => ({
	schoolProfileId: schoolId,
	userId: "user",
	kind: "daily_collections",
	enabled: true,
	deliveryTime: "18:00",
	timeZone: "Africa/Lagos",
	inApp: true,
	email: false,
	...overrides,
});

describe("timezone boundaries (Africa/Lagos, UTC+1)", () => {
	test("the school day turns over at 23:00 UTC", () => {
		expect(zonedClock(at("2026-12-01T22:59:00Z")).day).toBe("2026-12-01");
		expect(zonedClock(at("2026-12-01T23:00:00Z")).day).toBe("2026-12-02");
		expect(zonedClock(at("2026-11-30T23:30:00Z")).day).toBe("2026-12-01");
	});

	test("a Lagos day maps to ledger instants 23:00 UTC to 23:00 UTC", () => {
		const window = lagosDayWindow("2026-12-01", "2026-12-01");
		expect(window.startDate.toISOString()).toBe("2026-11-30T23:00:00.000Z");
		expect(window.endDate.toISOString()).toBe("2026-12-01T23:00:00.000Z");
	});

	test("a summary just after Lagos midnight covers the new day", () => {
		const period = summaryPeriod(
			"daily_collections",
			at("2026-11-30T23:05:00Z"),
		);
		expect(period.key).toBe("2026-12-01");
		expect(period.from).toBe("2026-12-01");
	});

	test("delivery time is compared in school time, not UTC", () => {
		const daily = subscription();
		expect(isSummaryDue(daily, at("2026-12-01T16:59:00Z"))).toBe(false);
		expect(isSummaryDue(daily, at("2026-12-01T17:00:00Z"))).toBe(true);
		expect(isSummaryDue(daily, at("2026-12-01T22:59:00Z"))).toBe(true);
		// Lagos 00:30 the next day: before that day's delivery time.
		expect(isSummaryDue(daily, at("2026-12-01T23:30:00Z"))).toBe(false);
		expect(
			isSummaryDue({ ...daily, enabled: false }, at("2026-12-01T20:00:00Z")),
		).toBe(false);
	});

	test("weekly summaries go out on Friday and cover Monday to Friday", () => {
		const weekly = subscription({ kind: "weekly_collections" });
		// Thu 3 Dec 2026, 19:00 Lagos.
		expect(isSummaryDue(weekly, at("2026-12-03T18:00:00Z"))).toBe(false);
		// Fri 4 Dec 2026, 19:00 Lagos.
		expect(isSummaryDue(weekly, at("2026-12-04T18:00:00Z"))).toBe(true);
		const period = summaryPeriod(
			"weekly_collections",
			at("2026-12-04T18:00:00Z"),
		);
		expect(period.key).toBe("2026-11-30");
		expect(period.from).toBe("2026-11-30");
		expect(period.to).toBe("2026-12-04");
	});
});

describe("role scoping", () => {
	const sectionsFor = async (role: string, allowedRoles?: string[]) =>
		(
			await resolveSummaryAccess(fakeDb(role, { allowedRoles }).db, {
				schoolId,
				userId: "user",
			})
		)?.sections ?? null;

	test("Admin gets collections, who owes and admissions", async () => {
		expect(await sectionsFor("Admin")).toEqual({
			collections: true,
			owing: true,
			admissions: true,
		});
	});

	test("Accountant gets money sections only", async () => {
		expect(await sectionsFor("Accountant")).toEqual({
			collections: true,
			owing: true,
			admissions: false,
		});
	});

	test("Registrar gets admissions only", async () => {
		expect(await sectionsFor("Registrar")).toEqual({
			collections: false,
			owing: false,
			admissions: true,
		});
	});

	test("Teachers get no sections and are skipped", async () => {
		expect(await sectionsFor("Teacher")).toEqual({
			collections: false,
			owing: false,
			admissions: false,
		});
		const { db, notifications } = fakeDb("Teacher");
		expect(
			await deliverSummary(db, subscription(), {
				now: at("2026-12-01T17:30:00Z"),
			}),
		).toEqual({
			status: "skipped",
			reason: "no_sections",
		});
		expect(notifications).toHaveLength(0);
	});

	test("a role the school has not allowed gets nothing", async () => {
		expect(await sectionsFor("Accountant", ["Admin"])).toBeNull();
	});

	test("a Registrar's summary leaves out money", async () => {
		const { db, deliveries } = fakeDb("Registrar");
		await deliverSummary(db, subscription(), {
			now: at("2026-12-01T17:30:00Z"),
		});
		const content = deliveries[0]?.content as {
			collections: unknown;
			owing: unknown;
			admissions: { count: number };
		};
		expect(content.collections).toBeNull();
		expect(content.owing).toBeNull();
		expect(content.admissions.count).toBe(2);
	});
});

describe("idempotency", () => {
	const now = at("2026-12-01T17:15:00Z");

	test("one summary per school, user and day", async () => {
		const { db, deliveries, notifications } = fakeDb("Admin");
		const first = await deliverSummary(db, subscription(), { now });
		expect(first.status).toBe("sent");
		expect(
			await deliverSummary(db, subscription(), {
				now: at("2026-12-01T21:00:00Z"),
			}),
		).toEqual({ status: "duplicate" });
		expect(deliveries).toHaveLength(1);
		expect(notifications).toHaveLength(1);
		// The next Lagos day is a new period.
		const next = await deliverSummary(db, subscription(), {
			now: at("2026-12-02T17:15:00Z"),
		});
		expect(next.status).toBe("sent");
		expect(deliveries.map((row) => row.periodKey)).toEqual([
			"2026-12-01",
			"2026-12-02",
		]);
	});

	test("concurrent runs claim the period once", async () => {
		const { db, notifications } = fakeDb("Admin");
		const outcomes = await Promise.all([
			deliverSummary(db, subscription(), { now }),
			deliverSummary(db, subscription(), { now }),
			deliverSummary(db, subscription(), { now }),
		]);
		expect(outcomes.filter((item) => item.status === "sent")).toHaveLength(1);
		expect(notifications).toHaveLength(1);
	});

	test("repeated scheduler runs send once", async () => {
		const { db, notifications } = fakeDb("Admin");
		expect((await runDueSummaries(db, { now })).sent).toBe(1);
		const again = await runDueSummaries(db, {
			now: at("2026-12-01T17:30:00Z"),
		});
		expect(again).toMatchObject({ due: 1, sent: 0, duplicate: 1 });
		expect(notifications).toHaveLength(1);
		// Before 18:00 Lagos nothing is due.
		expect(
			(await runDueSummaries(db, { now: at("2026-12-02T16:45:00Z") })).due,
		).toBe(0);
	});

	test("a failed summary is retried by the next run", async () => {
		let fail = true;
		const { db, deliveries } = fakeDb("Admin", { failContent: () => fail });
		const failed = await deliverSummary(db, subscription(), { now });
		expect(failed.status).toBe("failed");
		expect(deliveries[0]?.status).toBe("failed");
		fail = false;
		const retried = await deliverSummary(db, subscription(), { now });
		expect(retried.status).toBe("sent");
		expect(deliveries).toHaveLength(1);
		expect(deliveries[0]?.status).toBe("sent");
	});

	test("a preview does not use up the day's summary", async () => {
		const { db, deliveries } = fakeDb("Admin");
		await deliverSummary(db, subscription(), {
			now: at("2026-12-01T10:00:00Z"),
			preview: true,
		});
		const scheduled = await deliverSummary(db, subscription(), { now });
		expect(scheduled.status).toBe("sent");
		expect(deliveries.map((row) => row.periodKey)).toEqual([
			"preview-2026-12-01T11:00",
			"2026-12-01",
		]);
	});

	test("email goes through the sender and is recorded", async () => {
		const { db, deliveries } = fakeDb("Admin");
		const sent: string[] = [];
		const outcome = await deliverSummary(db, subscription({ email: true }), {
			now,
			sendEmail: async ({ to, subject }) => {
				sent.push(`${to}|${subject}`);
				return "console";
			},
		});
		expect(outcome).toMatchObject({ status: "sent", emailStatus: "console" });
		expect(sent).toEqual([
			"owner@example.com|Daarul Hadith: Today's collections: ₦245,000",
		]);
		expect(deliveries[0]?.emailStatus).toBe("console");
	});
});

describe("rendering", () => {
	test("headline, one-line body and escaped email", async () => {
		const { db, deliveries } = fakeDb("Admin");
		await deliverSummary(db, subscription(), {
			now: at("2026-12-01T17:15:00Z"),
		});
		const content = deliveries[0]?.content as Parameters<
			typeof renderSummaryNotification
		>[0];
		const notification = renderSummaryNotification(content);
		expect(notification.title).toBe("Today's collections: ₦245,000");
		expect(notification.body).toBe(
			"1 fee · Staff ₦40,000 · Spent ₦0 · 2 admissions · Owing ₦699,000",
		);
		expect(notification.link).toBe(
			"/assistant?summary=daily_collections&period=2026-12-01",
		);
		const email = renderSummaryEmail(
			{ ...content, schoolName: "<b>School</b>" },
			{ dashboardOrigin: "https://daarulhadith.example" },
		);
		expect(email.html).toContain("&lt;b&gt;School&lt;/b&gt;");
		expect(email.html).toContain("See who owes");
		expect(email.html).toContain("Aisha Bello");
	});

	test("a quiet day says so", async () => {
		const { db, deliveries } = fakeDb("Accountant", { paid: 0 });
		await deliverSummary(db, subscription(), {
			now: at("2026-12-01T17:15:00Z"),
		});
		const content = deliveries[0]?.content as Parameters<
			typeof renderSummaryNotification
		>[0];
		expect(renderSummaryNotification(content).title).toBe(
			"No payments recorded today",
		);
	});
});
