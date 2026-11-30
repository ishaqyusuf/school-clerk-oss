import { expect, test } from "bun:test";
import { outstandingFeesQuery } from "@school-clerk/ai/contracts";
import { Prisma } from "@school-clerk/db";
import type { TRPCContext } from "../trpc/init";
import type { AssistantActor } from "./actor";

process.env.DATABASE_URL ??= "postgresql://test:test@127.0.0.1:5432/test";
const { feeFilterSql, labelMatches, readOutstandingFees } = await import(
	"./outstanding-fees"
);

const schoolId = "school";
const actor = {
	schoolId,
	sessionId: "session",
	termId: "term-3",
	userId: "admin",
	availableTools: ["readOutstandingFees"],
} as AssistantActor;

const terms = [
	{
		id: "term-3",
		title: "Third Term",
		startDate: new Date("2026-11-14"),
		sessionId: "session",
		session: { title: "1446/1448" },
	},
	{
		id: "term-2",
		title: "2nd Term",
		startDate: new Date("2026-07-18"),
		sessionId: "session",
		session: { title: "1446/1448" },
	},
	{
		id: "term-old",
		title: "2nd Term",
		startDate: new Date("2025-07-25"),
		sessionId: "old",
		session: { title: "1445/1446" },
	},
];

function fixture(role = "Accountant") {
	const sql: { text: string; values: unknown[] }[] = [];
	const ctx = {
		currentUser: { role },
		profile: { studentNameFormat: undefined },
		db: {
			sessionTerm: {
				findFirst: async ({
					where,
				}: { where: { id?: string; startDate?: { lt: Date } } }) =>
					where.id
						? (terms.find((term) => term.id === where.id) ?? null)
						: (terms.find(
								(term) =>
									where.startDate && term.startDate < where.startDate.lt,
							) ?? null),
				findMany: async () => terms,
			},
			classRoomDepartment: {
				findMany: async ({
					where,
				}: { where: { classRoom?: { schoolSessionId: string } } }) => {
					expect(where.classRoom?.schoolSessionId).toBe("session");
					return [
						{
							id: "p1a",
							departmentName: "A",
							classRoom: { name: "Primary 1" },
						},
						{
							id: "p1b",
							departmentName: "B",
							classRoom: { name: "Primary 1" },
						},
						{ id: "jss1", departmentName: null, classRoom: { name: "JSS 1" } },
					];
				},
			},
			$queryRaw: async (query: Prisma.Sql) => {
				sql.push({ text: query.sql, values: query.values });
				if (query.sql.includes("COUNT(DISTINCT sid)"))
					return [
						{
							total: new Prisma.Decimal("17000.50"),
							students: 3n,
							rows: 3n,
							charges: 5n,
							classes: 2n,
						},
					];
				if (query.sql.includes("GROUP BY o.cid"))
					return [
						{
							cid: "p1a",
							class_name: "Primary 1",
							department_name: "A",
							total: new Prisma.Decimal("11000.50"),
							students: 2n,
						},
						{
							cid: null,
							class_name: null,
							department_name: null,
							total: new Prisma.Decimal("6000"),
							students: 1n,
						},
					];
				return [
					{
						sid: "s1",
						cid: "p1a",
						name: "Abdullahi",
						surname: "Musa",
						other_name: null,
						class_name: "Primary 1",
						department_name: "A",
						total: new Prisma.Decimal("7000.50"),
						fees: ["Basic Tuition Fee", "Books"],
					},
					{
						sid: "s2",
						cid: null,
						name: "عائشة",
						surname: "إبراهيم",
						other_name: null,
						class_name: null,
						department_name: null,
						total: new Prisma.Decimal("6000"),
						fees: ["Basic Tuition Fee"],
					},
				];
			},
		},
	} as unknown as TRPCContext;
	return { ctx, sql };
}

const run = (input: unknown, role?: string) => {
	const { ctx, sql } = fixture(role);
	return readOutstandingFees(
		ctx,
		actor,
		outstandingFeesQuery.parse(input),
	).then((result) => ({ result, sql }));
};

test("labels match words in any order, ignoring case and Arabic marks", () => {
	expect(labelMatches("Primary 1 A", "primary 1a")).toBe(false);
	expect(labelMatches("Primary 1 A", "a primary 1")).toBe(true);
	expect(labelMatches("2nd Term · 1446/1448", "2nd term 1446")).toBe(true);
	expect(labelMatches("الفترة الأولى", "الْفترة الأولى")).toBe(true);
	expect(labelMatches("JSS 1", "")).toBe(false);
});

test("fee filter matches titles and item names, and tuition also matches the item type", () => {
	const tuition = feeFilterSql({ fee: "Tuition" });
	expect(tuition.sql).toContain("c.title ILIKE");
	expect(tuition.sql).toContain("i.type = 'TUITION_FEE'");
	expect(tuition.values).toEqual(["%Tuition%", "%Tuition%"]);
	const books = feeFilterSql({ fee: "50%_off", feeType: "BOOK" });
	expect(books.sql).not.toContain("'TUITION_FEE'");
	expect(books.values).toEqual(["%50\\%\\_off%", "%50\\%\\_off%", "BOOK"]);
	expect(feeFilterSql({}).sql).toBe("");
});

test("current term totals come from server aggregates and rows stay bounded", async () => {
	const { result, sql } = await run({});
	expect(sql).toHaveLength(3);
	for (const query of sql) {
		expect(query.values).toContain(schoolId);
		expect(query.values).toContain("term-3");
		expect(query.text).toContain(`c."payerType" = 'STUDENT'`);
		expect(query.text).toContain('c.amount > c."amountPaid"');
	}
	expect(sql.slice(1).every((query) => query.values.includes(40))).toBe(true);
	expect(result).toMatchObject({
		term: "Third Term · 1446/1448",
		totalOutstanding: 17000.5,
		studentCount: 3,
		chargeCount: 5,
		classCount: 2,
		truncated: true,
		href: "/finance/student-payments/owing",
		filters: { classrooms: [], fee: null, feeType: null },
	});
	expect(result.classes).toEqual([
		{
			classroomId: "p1a",
			name: "Primary 1 A",
			outstanding: 11000.5,
			studentCount: 2,
		},
		{ classroomId: null, name: "No class", outstanding: 6000, studentCount: 1 },
	]);
	expect(result.students[0]).toMatchObject({
		studentId: "s1",
		classroom: "Primary 1 A",
		outstanding: 7000.5,
		fees: ["Basic Tuition Fee", "Books"],
	});
	expect(result.students[1]?.name).toContain("عائشة");
});

test("previous, named and all-term filters resolve the right term", async () => {
	expect((await run({ term: "previous" })).sql[0]?.values).toContain("term-2");
	const named = await run({ term: "named", termName: "2nd term 1445" });
	expect(named.result.term).toBe("2nd Term · 1445/1446");
	expect(named.sql[0]?.values).toContain("term-old");
	const all = await run({ term: "all" });
	expect(all.result.term).toBe("All terms");
	expect(all.sql[0]?.text).not.toContain(`c."sessionTermId" =`);
	await expect(run({ term: "named", termName: "Summer" })).rejects.toThrow(
		'No term matched "Summer".',
	);
	await expect(run({ term: "named" })).rejects.toThrow("Name the term");
});

test("class filter prefers an exact class and otherwise includes every arm", async () => {
	const exact = await run({ classroom: "primary 1 a", fee: "tuition" });
	expect(exact.result.filters).toEqual({
		classrooms: ["Primary 1 A"],
		fee: "tuition",
		feeType: null,
	});
	expect(exact.sql[0]?.values).toContain("p1a");
	expect(exact.sql[0]?.values).not.toContain("p1b");
	expect(exact.sql[0]?.text).toContain("i.type = 'TUITION_FEE'");
	const arms = await run({ classroom: "Primary 1" });
	expect(arms.result.filters.classrooms).toEqual([
		"Primary 1 A",
		"Primary 1 B",
	]);
	await expect(run({ classroom: "SS 3" })).rejects.toThrow(
		'No class matched "SS 3".',
	);
});

test("non-finance roles cannot read who owes", async () => {
	await expect(run({}, "Teacher")).rejects.toThrow(
		"You do not have permission to view finance records.",
	);
});
