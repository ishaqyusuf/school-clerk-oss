import { describe, expect, test } from "bun:test";
import {
	parseReportCards,
	parseResultsScopeDenied,
	parseResultsSummary,
	resultsSummaryQuery,
} from "@school-clerk/ai/contracts";

process.env.DATABASE_URL ??=
	"postgresql://postgres:postgres@127.0.0.1:55432/school_clerk";

const {
	bandIndex,
	buildResultsTools,
	readReportCards,
	readResultsSummary,
	reportCardLinks,
	scoreKey,
	summarizeClassResults,
	weightedScore,
} = await import("./results-summary");
type Ctx = Parameters<typeof readResultsSummary>[0];
type Actor = Parameters<typeof readResultsSummary>[1];

const students = ["Aisha", "Bilal", "Fatima", "Musa", "Yusuf"].map((name) => ({
	termFormId: `tf-${name}`,
	studentId: `s-${name}`,
	name,
}));
// Arabic: test out of 20 weighted 40%, exam out of 60 weighted 60%.
const arabic = {
	id: "ds-arabic",
	title: "Arabic",
	assessments: [
		{ id: 1, obtainable: 20, percentageObtainable: 40 },
		{ id: 2, obtainable: 60, percentageObtainable: 60 },
		// Recorded but not printed: ignored like on the report card.
		{ id: 3, obtainable: 10, percentageObtainable: 0 },
	],
};
const fiqh = {
	id: "ds-fiqh",
	title: "Fiqh",
	assessments: [{ id: 4, obtainable: 100, percentageObtainable: 100 }],
};
function scores(entries: [number, string, number | null][]) {
	return new Map(
		entries.map(([id, name, value]) => [scoreKey(id, `tf-${name}`), value]),
	);
}

describe("summary math", () => {
	test("weights scores like the printed report card", () => {
		expect(weightedScore({ id: 1, obtainable: 20, percentageObtainable: 40 }, 15)).toBe(30);
		expect(weightedScore({ id: 4, obtainable: 100, percentageObtainable: 100 }, 72)).toBe(72);
		expect(weightedScore({ id: 1, obtainable: 20, percentageObtainable: 40 }, null)).toBeNull();
		expect(weightedScore({ id: 1, obtainable: null, percentageObtainable: 40 }, 5)).toBeNull();
		expect(bandIndex(89.6)).toBe(4); // floors into 80–89
		expect(bandIndex(49.9)).toBe(0);
		expect(bandIndex(100)).toBe(5);
	});

	test("average, highest, lowest, distribution and ties for one subject", () => {
		const result = summarizeClassResults({
			students,
			subjects: [arabic],
			scores: scores([
				[1, "Aisha", 20], [2, "Aisha", 54], // 40 + 54 = 94
				[1, "Bilal", 10], [2, "Bilal", 30], // 20 + 30 = 50
				[1, "Fatima", 15], [2, "Fatima", 45], // 30 + 45 = 75
				[1, "Musa", 10], [2, "Musa", 30], // 50, ties with Bilal
				[3, "Yusuf", 9], // unprinted only: no score
			]),
			count: 2,
		});
		expect(result.enrolled).toBe(5);
		expect(result.scored).toBe(4);
		expect(result.complete).toBe(4);
		expect(result.average).toBe(67.3); // (94 + 50 + 75 + 50) / 4
		expect(result.highest).toMatchObject({ name: "Aisha", percent: 94, position: 1 });
		expect(result.lowest).toMatchObject({ name: "Musa", percent: 50, position: 3 });
		expect(result.top.map((row) => row.name)).toEqual(["Aisha", "Fatima"]);
		// Lowest first; tied students share position 3.
		expect(result.bottom.map((row) => [row.name, row.position])).toEqual([
			["Musa", 3],
			["Bilal", 3],
		]);
		expect(result.distribution.map((band) => band.count)).toEqual([0, 2, 0, 1, 0, 1]);
		expect(result.missing).toMatchObject({ students: 1, scores: 2 });
		expect(result.missing.rows[0]).toMatchObject({ name: "Yusuf", subjects: ["Arabic"], missingCount: 2 });
	});

	test("class overall uses report-card totals and flags missing subjects", () => {
		const result = summarizeClassResults({
			students: students.slice(0, 3),
			subjects: [arabic, fiqh],
			scores: scores([
				[1, "Aisha", 20], [2, "Aisha", 60], [4, "Aisha", 80], // 180/200
				[1, "Bilal", 10], [2, "Bilal", 30], // Fiqh missing: 50/200
				[4, "Fatima", 0], [1, "Fatima", 0], [2, "Fatima", 0], // recorded zeros
			]),
		});
		expect(result.subjectCount).toBe(2);
		expect(result.scored).toBe(3);
		expect(result.complete).toBe(2);
		expect(result.top.map((row) => [row.name, row.percent, row.incomplete])).toEqual([
			["Aisha", 90, false],
			["Bilal", 25, true],
			["Fatima", 0, false],
		]);
		// Bottom never repeats students already listed at the top.
		expect(result.bottom).toEqual([]);
		expect(result.missing.bySubject).toEqual([{ subject: "Fiqh", students: 1 }]);
		expect(result.missing.rows.map((row) => row.name)).toEqual(["Bilal"]);
	});

	test("an unscored class has no average and lists everyone as missing", () => {
		const result = summarizeClassResults({
			students: students.slice(0, 2),
			subjects: [fiqh],
			scores: new Map(),
		});
		expect(result.average).toBeNull();
		expect(result.highest).toBeNull();
		expect(result.top).toEqual([]);
		expect(result.missing).toMatchObject({ students: 2, scores: 2, truncated: false });
	});

	test("missing rows are bounded for the model", () => {
		const many = Array.from({ length: 55 }, (_, index) => ({
			termFormId: `tf-${index}`,
			studentId: `s-${index}`,
			name: `Student ${String(index).padStart(2, "0")}`,
		}));
		const result = summarizeClassResults({ students: many, subjects: [fiqh], scores: new Map() });
		expect(result.missing.students).toBe(55);
		expect(result.missing.rows).toHaveLength(40);
		expect(result.missing.truncated).toBe(true);
	});
});

describe("report card handoff", () => {
	test("opens the existing report page with the class's cards selected", () => {
		const links = reportCardLinks({
			teacher: false,
			termId: "term-1",
			classroomId: "dep-p3",
			termFormIds: ["tf-a", "tf-b"],
		});
		const url = new URL(links.href, "https://school.test");
		expect(url.pathname).toBe("/academic/reports");
		expect(url.searchParams.get("departmentId")).toBe("dep-p3");
		expect(url.searchParams.get("termId")).toBe("term-1");
		expect(url.searchParams.get("printOrder")).toBe("tf-a,tf-b");
		expect(links.pdfHref).toStartWith("/api/pdf/report-card?");
		expect(new URL(links.pdfHref ?? "", "https://school.test").searchParams.get("termFormIds")).toBe("tf-a,tf-b");
	});

	test("teachers use their own report page; large classes open unselected", () => {
		const ids = Array.from({ length: 250 }, (_, index) => `tf-${index}`);
		const links = reportCardLinks({ teacher: true, termId: "t", classroomId: "d", termFormIds: ids });
		expect(links.href).toStartWith("/teacher/reports?");
		expect(links.href).not.toContain("printOrder");
		expect(links.pdfHref).toBeNull();
	});
});

// ── Loader with a fake database ────────────────────────────────────────────

const classrooms = [
	{ id: "dep-p3", departmentName: "Primary 3", classRoom: { name: "Primary 3" } },
	{ id: "dep-jss1", departmentName: "JSS1", classRoom: { name: "JSS1" } },
	{ id: "dep-p2a", departmentName: "A", classRoom: { name: "Primary 2" } },
	{ id: "dep-p2b", departmentName: "B", classRoom: { name: "Primary 2" } },
];
const subjectRows = [
	{ id: "ds-arabic", subject: { title: "Arabic" }, assessments: arabic.assessments.slice(0, 2) },
	{ id: "ds-fiqh", subject: { title: "Fiqh" }, assessments: fiqh.assessments },
];
const term = {
	id: "term-1",
	title: "First Term",
	startDate: new Date("2026-09-01"),
	sessionId: "sess-1",
	session: { title: "2026/2027" },
};

function setup(teacherScope: Actor["teacherScope"] = null) {
	const calls: Record<string, unknown[]> = {};
	const log = (name: string, args: unknown) => {
		calls[name] = [...(calls[name] ?? []), args];
	};
	const ctx = {
		profile: { studentNameFormat: "FIRST_SURNAME_OTHER" },
		db: {
			sessionTerm: { findFirst: async () => term, findMany: async () => [term] },
			classRoomDepartment: {
				findMany: async (args: { where: { id?: { in: string[] } } }) => {
					log("classRoomDepartment", args);
					const ids = args.where.id?.in;
					return ids ? classrooms.filter((row) => ids.includes(row.id)) : classrooms;
				},
			},
			departmentSubject: { findMany: async () => subjectRows },
			studentTermForm: {
				findMany: async (args: unknown) => {
					log("studentTermForm", args);
					return students.slice(0, 2).map((row) => ({
						id: row.termFormId,
						student: { id: row.studentId, name: row.name, surname: "Test", otherName: null },
					}));
				},
			},
			studentAssessmentRecord: {
				findMany: async (args: { where: { classSubjectAssessmentId: { in: number[] } } }) => {
					log("studentAssessmentRecord", args);
					return [
						{ classSubjectAssessmentId: 1, studentTermFormId: "tf-Aisha", obtained: 18 },
						{ classSubjectAssessmentId: 2, studentTermFormId: "tf-Aisha", obtained: 50 },
						{ classSubjectAssessmentId: 4, studentTermFormId: "tf-Aisha", obtained: 70 },
						{ classSubjectAssessmentId: 1, studentTermFormId: "tf-Bilal", obtained: 10 },
					].filter((row) => args.where.classSubjectAssessmentId.in.includes(row.classSubjectAssessmentId));
				},
			},
		},
	} as unknown as Ctx;
	const actor = {
		schoolId: "school-1",
		termId: "term-1",
		sessionId: "sess-1",
		teacherScope,
		availableTools: ["readResultsSummary", "openReportCards"],
	} as unknown as Actor;
	return { ctx, actor, calls };
}
const query = (input: Record<string, unknown>) => resultsSummaryQuery.parse(input);

describe("loader", () => {
	test("admins see a subject summary that matches the result contract", async () => {
		const { ctx, actor } = setup();
		const result = await readResultsSummary(ctx, actor, query({ classroom: "Primary 3", subject: "arabic" }));
		expect(parseResultsSummary(result)).not.toBeNull();
		expect(result).toMatchObject({
			classroom: "Primary 3",
			subject: "Arabic",
			subjectsCovered: "all",
			enrolled: 2,
			scored: 2,
			average: 53, // Aisha 86, Bilal 20 (exam missing)
			reportCards: { studentCount: 2, incompleteCount: 1 },
		});
		expect(result.missing.rows).toEqual([
			{ studentId: "s-Bilal", name: "Bilal Test", subjects: ["Arabic"], missingCount: 1 },
		]);
	});

	test("an ambiguous class asks which arm", async () => {
		const { ctx, actor } = setup();
		await expect(readResultsSummary(ctx, actor, query({ classroom: "Primary 2" }))).rejects.toThrow(
			"Ask which class",
		);
	});

	test("an unknown subject lists the class's subjects", async () => {
		const { ctx, actor } = setup();
		await expect(
			readResultsSummary(ctx, actor, query({ classroom: "Primary 3", subject: "Tajweed" })),
		).rejects.toThrow("Subjects: Arabic, Fiqh");
	});

	test("report cards hand off to the report page", async () => {
		const { ctx, actor } = setup();
		const result = await readReportCards(ctx, actor, { classroom: "Primary 3", term: "current" });
		expect(parseReportCards(result)).not.toBeNull();
		expect(result).toMatchObject({ classroom: "Primary 3", subjectCount: 2, missingStudents: 1 });
		expect(result.reportCards.href).toStartWith("/academic/reports?");
	});
});

describe("teacher restriction", () => {
	const scope = { classroomDepartmentIds: ["dep-p3"], departmentSubjectIds: ["ds-arabic"] };

	test("a teacher's class totals cover only their subjects", async () => {
		const { ctx, actor, calls } = setup(scope);
		const result = await readResultsSummary(ctx, actor, query({ classroom: "Primary 3" }));
		expect(result.subjectsCovered).toBe("assigned");
		expect(result.subjectCount).toBe(1);
		// Fiqh's assessment is never read.
		const recordArgs = calls.studentAssessmentRecord?.[0] as { where: { classSubjectAssessmentId: { in: number[] } } };
		expect(recordArgs.where.classSubjectAssessmentId.in).toEqual([1, 2]);
		expect(result.reportCards.href).toStartWith("/teacher/reports?");
	});

	test("a subject they don't teach is denied without reading scores", async () => {
		const { ctx, actor, calls } = setup(scope);
		const tools = buildResultsTools(ctx, actor, async () => {});
		const output = (await tools.readResultsSummary?.execute?.(
			query({ classroom: "Primary 3", subject: "Fiqh" }),
			{ toolCallId: "1", messages: [] },
		)) as { status: string; data: unknown };
		expect(output.status).toBe("denied");
		expect(parseResultsScopeDenied(output.data)).toMatchObject({
			message: "You don't teach \u2068Fiqh\u2069 in \u2068Primary 3\u2069.",
			classes: ["Primary 3"],
		});
		expect(calls.studentAssessmentRecord).toBeUndefined();
	});

	test("another class is denied, including report cards", async () => {
		const { ctx, actor, calls } = setup(scope);
		const tools = buildResultsTools(ctx, actor, async () => {});
		const output = (await tools.openReportCards?.execute?.(
			{ classroom: "JSS1", term: "current" },
			{ toolCallId: "1", messages: [] },
		)) as { status: string; data: { message: string } };
		expect(output.status).toBe("denied");
		expect(output.data.message).toBe("\u2068JSS1\u2069 isn't one of your classes.");
		expect(calls.studentTermForm).toBeUndefined();
	});

	test("an earlier term is denied for teachers", async () => {
		const { ctx, actor } = setup(scope);
		const other = { ...actor, termId: "term-2" } as Actor;
		const tools = buildResultsTools(ctx, other, async () => {});
		const output = (await tools.readResultsSummary?.execute?.(
			query({ classroom: "Primary 3" }),
			{ toolCallId: "1", messages: [] },
		)) as { status: string };
		expect(output.status).toBe("denied");
	});

	test("tools follow the role's available tools", () => {
		const { ctx, actor } = setup();
		const limited = { ...actor, availableTools: ["openReportCards"] } as Actor;
		expect(Object.keys(buildResultsTools(ctx, limited, async () => {}))).toEqual(["openReportCards"]);
	});
});
