import { describe, expect, test } from "bun:test";
import {
	attendanceDifferences,
	attendanceDraftInput,
	initialAttendanceStatuses,
} from "@school-clerk/ai/contracts";

process.env.DATABASE_URL ??=
	"postgresql://postgres:postgres@127.0.0.1:55432/school_clerk";

const {
	matchClassroom,
	matchRosterName,
	prepareAttendanceDraft,
	replaceIsStale,
} = await import("./attendance-draft");
type Ctx = Parameters<typeof prepareAttendanceDraft>[0];
type Deps = NonNullable<Parameters<typeof prepareAttendanceDraft>[3]>;

const roster = [
	{ id: "tf-aisha-b", first: "Aisha", surname: "Bello" },
	{ id: "tf-aisha-y", first: "Aisha", surname: "Yusuf" },
	{ id: "tf-musa", first: "Musa", surname: "Abdullahi" },
	{ id: "tf-bilal", first: "Bilal", surname: "Sani" },
	{ id: "tf-zainab", first: "Zainab", surname: "Umar" },
];
const rosterRows = roster.map((row) => ({
	id: row.id,
	schoolProfileId: "school-1",
	sessionTermId: "term-1",
	student: {
		id: `s-${row.id}`,
		name: row.first,
		surname: row.surname,
		otherName: null,
	},
}));
const classrooms = [
	{
		id: "dep-p2",
		departmentName: "Primary 2 Emerald",
		classRoom: { name: "Primary 2" },
	},
	{
		id: "dep-p4",
		departmentName: "Primary 4",
		classRoom: { name: "Primary 4" },
	},
];

function setup({
	teacherClasses = null as string[] | null,
	existing = null as null | {
		id: string;
		revision: number;
		statuses: Record<string, string>;
	},
} = {}) {
	const ctx = {
		db: {
			classRoomDepartment: { findMany: async () => classrooms },
			classRoomAttendance: {
				findFirst: async () =>
					existing && {
						id: existing.id,
						revision: existing.revision,
						attendanceTitle: "Daily attendance",
						studentAttendanceList: Object.entries(existing.statuses).map(
							([studentTermFormId, status]) => ({
								studentTermFormId,
								status,
								isPresent: status === "PRESENT" || status === "LATE",
							}),
						),
					},
			},
		},
	} as unknown as Ctx;
	const deps = {
		teacherAccess: async () =>
			teacherClasses && {
				classRoomDepartmentIds: teacherClasses,
				departmentSubjectIds: [],
			},
		roster: async () => rosterRows,
		now: () => new Date("2026-11-30T09:00:00.000Z"),
	} as unknown as Deps;
	return { ctx, deps };
}
const actor = {
	schoolId: "school-1",
	sessionId: "session-1",
	termId: "term-1",
};
const prompt = attendanceDraftInput.parse({
	classroom: "Primary 2",
	exceptions: [
		{ name: "Aisha", status: "ABSENT" },
		{ name: "Musa", status: "ABSENT" },
		{ name: "Bilal", status: "LATE" },
	],
});

describe("assistant attendance draft", () => {
	test("starts everyone present and applies uniquely matched exceptions", async () => {
		const { ctx, deps } = setup();
		const result = await prepareAttendanceDraft(ctx, actor, prompt, deps);
		if ("blocked" in result) throw new Error(result.message);
		const { card } = result;
		expect(card.classroom).toEqual({ id: "dep-p2", name: "Primary 2 Emerald" });
		expect(card.date).toBe("2026-11-30");
		expect(card.roster).toHaveLength(5);
		expect(card.existing).toBeNull();

		const statuses = initialAttendanceStatuses(card);
		expect(statuses.get("tf-musa")).toBe("ABSENT");
		expect(statuses.get("tf-bilal")).toBe("LATE");
		expect(statuses.get("tf-zainab")).toBe("PRESENT");
		// Two students named Aisha: nobody is marked until the operator chooses.
		const aisha = card.exceptions.find((row) => row.name === "Aisha");
		expect(aisha?.matches.map((row) => row.id)).toEqual([
			"tf-aisha-b",
			"tf-aisha-y",
		]);
		expect(statuses.get("tf-aisha-b")).toBe("PRESENT");
		expect(statuses.get("tf-aisha-y")).toBe("PRESENT");
	});

	test("keeps unmatched names for the operator and resolves full names", () => {
		const people = roster.map((row) => ({
			id: row.id,
			name: `${row.first} ${row.surname}`,
		}));
		expect(matchRosterName("Hamza", people)).toEqual([]);
		expect(matchRosterName("aisha yusuf", people).map((row) => row.id)).toEqual(
			["tf-aisha-y"],
		);
		expect(matchRosterName("Bila", people).map((row) => row.id)).toEqual([
			"tf-bilal",
		]);
		expect(matchRosterName("Āisha Bello", people).map((row) => row.id)).toEqual(
			["tf-aisha-b"],
		);
		const arabic = [{ id: "tf-ar", name: "عائشة إبراهيم" }];
		expect(matchRosterName("عائشه ابراهيم", arabic)).toEqual(arabic);
	});

	test("resolves yesterday and refuses a future day", async () => {
		const { ctx, deps } = setup();
		const yesterday = await prepareAttendanceDraft(
			ctx,
			actor,
			{ ...prompt, daysAgo: 1 },
			deps,
		);
		expect("card" in yesterday && yesterday.card.date).toBe("2026-11-29");
		const future = await prepareAttendanceDraft(
			ctx,
			actor,
			{ ...prompt, date: "2026-12-01" },
			deps,
		);
		expect(future).toMatchObject({ blocked: true });
	});

	test("shows differences from attendance already recorded that day", async () => {
		const { ctx, deps } = setup({
			existing: {
				id: "att-1",
				revision: 2,
				statuses: {
					"tf-aisha-b": "PRESENT",
					"tf-aisha-y": "PRESENT",
					"tf-musa": "PRESENT",
					"tf-bilal": "ABSENT",
					"tf-zainab": "EXCUSED",
				},
			},
		});
		const result = await prepareAttendanceDraft(ctx, actor, prompt, deps);
		if ("blocked" in result) throw new Error(result.message);
		expect(result.card.existing).toMatchObject({ id: "att-1", revision: 2 });
		const statuses = initialAttendanceStatuses(result.card);
		statuses.set("tf-aisha-y", "ABSENT"); // operator picks Aisha Yusuf
		expect(attendanceDifferences(result.card, statuses)).toEqual([
			{
				id: "tf-aisha-y",
				name: "Aisha Yusuf",
				before: "PRESENT",
				after: "ABSENT",
			},
			{
				id: "tf-musa",
				name: "Musa Abdullahi",
				before: "PRESENT",
				after: "ABSENT",
			},
			{ id: "tf-bilal", name: "Bilal Sani", before: "ABSENT", after: "LATE" },
			{
				id: "tf-zainab",
				name: "Zainab Umar",
				before: "EXCUSED",
				after: "PRESENT",
			},
		]);
	});

	test("requires a replace confirmation that matches the recorded revision", () => {
		const live = { id: "att-1", revision: 2 };
		expect(replaceIsStale(live, undefined)).toBe(true);
		expect(replaceIsStale(live, { attendanceId: "att-1", revision: 1 })).toBe(
			true,
		);
		expect(replaceIsStale(live, { attendanceId: "att-1", revision: 2 })).toBe(
			false,
		);
		expect(replaceIsStale(null, undefined)).toBe(false);
		expect(replaceIsStale(null, { attendanceId: "att-1", revision: 2 })).toBe(
			true,
		);
	});

	test("lets a teacher draft only their own classes", async () => {
		const { ctx, deps } = setup({ teacherClasses: ["dep-p2"] });
		const own = await prepareAttendanceDraft(ctx, actor, prompt, deps);
		expect("card" in own).toBe(true);
		const other = await prepareAttendanceDraft(
			ctx,
			actor,
			{ ...prompt, classroom: "Primary 4" },
			deps,
		);
		expect(other).toMatchObject({
			blocked: true,
			message: expect.stringContaining("isn't one of your classes"),
			classrooms: ["Primary 2 Emerald"],
		});
		// A teacher with one class may omit it.
		const implicit = await prepareAttendanceDraft(
			ctx,
			actor,
			{ ...prompt, classroom: undefined },
			deps,
		);
		expect("card" in implicit && implicit.card.classroom.id).toBe("dep-p2");
	});

	test("asks which class when an Admin's class name is ambiguous", async () => {
		const { ctx, deps } = setup();
		const result = await prepareAttendanceDraft(
			ctx,
			actor,
			{ ...prompt, classroom: undefined },
			deps,
		);
		expect(result).toMatchObject({
			blocked: true,
			classrooms: ["Primary 2 Emerald", "Primary 4"],
		});
		const rooms = classrooms.map((row) => ({
			id: row.id,
			name: row.departmentName,
			parts: [row.departmentName, row.classRoom.name],
			tokens: `${row.departmentName} ${row.classRoom.name}`
				.toLowerCase()
				.split(" "),
		}));
		expect(matchClassroom("primary 2", rooms).map((row) => row.id)).toEqual([
			"dep-p2",
		]);
		expect(matchClassroom("Primary", rooms)).toHaveLength(2);
	});
});
