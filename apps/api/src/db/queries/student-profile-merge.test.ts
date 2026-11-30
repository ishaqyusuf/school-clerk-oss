import { describe, expect, test } from "bun:test";
import {
	mergeStudentProfiles,
	previewStudentProfileMerge,
} from "./student-profile-merge";

function student(
	id: string,
	terms: string[],
	sessions: string[] = [],
	sheet: { results?: number; attendance?: number; charges?: number } = {},
) {
	return {
		id,
		name: "بلقيس",
		surname: "إبراهيم",
		otherName: null,
		gender: "Female",
		createdAt: new Date("2026-01-01"),
		termForms: terms.map((term) => ({
			id: `${id}-${term}`,
			sessionTermId: term,
			studentSessionFormId: `${id}-session`,
			classroomDepartmentId: `${id}-class`,
			_count: {
				assessmentRecords: sheet.results ?? 0,
				attendanceList: sheet.attendance ?? 0,
				financeCharges: sheet.charges ?? 0,
			},
			sessionTerm: { title: term, session: { title: "1446" } },
			classroomDepartment: null,
		})),
		sessionForms: sessions.map((session) => ({
			id: `${id}-${session}`,
			schoolSessionId: session,
		})),
		_count: {
			financePayments: 1,
			financeCharges: 1,
			assessmentRecords: 0,
			guardians: 0,
			withdrawals: 0,
		},
	};
}

function context(db: Record<string, unknown>, role = "Admin") {
	return {
		db,
		profile: {
			schoolId: "school-1",
			termId: "term-3",
			studentNameFormat: "FIRST_SURNAME_OTHER",
		},
		currentUser: { id: "user-1", role },
	} as any;
}

describe("student profile merge", () => {
	test("blocks copies enrolled in the same term", async () => {
		const db = {
			students: {
				findMany: async () => [
					student("a", ["term-1"]),
					student("b", ["term-1"]),
				],
			},
		};
		const preview = await previewStudentProfileMerge(context(db), {
			primaryStudentId: "a",
			duplicateStudentIds: ["b"],
		});
		expect(preview.canMerge).toBe(false);
		expect(preview.conflicts).toEqual([
			"Choose which sheet to keep for 1446 · term-1.",
		]);
	});

	test("needs one sheet per shared term and archive consent", async () => {
		const db = {
			students: {
				findMany: async () => [
					student("a", ["term-1"], [], { charges: 1 }),
					student("b", ["term-1"], [], { results: 4, attendance: 2 }),
				],
			},
		};
		const input = {
			primaryStudentId: "a",
			duplicateStudentIds: ["b"],
			keepTermForms: { "term-1": "a-term-1" },
		};
		const unconfirmed = await previewStudentProfileMerge(context(db), input);
		expect(unconfirmed.conflicts).toEqual([
			"Confirm that results and attendance on the removed sheets will be archived.",
		]);
		const confirmed = await previewStudentProfileMerge(context(db), {
			...input,
			acceptArchive: true,
		});
		expect(confirmed.canMerge).toBe(true);
		expect(confirmed.archive).toMatchObject({
			sheets: 1,
			results: 4,
			attendance: 2,
		});
	});

	test("refuses two sheets with charges in one term", async () => {
		const db = {
			students: {
				findMany: async () => [
					student("a", ["term-1"], [], { charges: 1 }),
					student("b", ["term-1"], [], { charges: 2 }),
				],
			},
		};
		const preview = await previewStudentProfileMerge(context(db), {
			primaryStudentId: "a",
			duplicateStudentIds: ["b"],
			keepTermForms: { "term-1": "b-term-1" },
		});
		expect(preview.conflicts[0]).toContain("billed twice");
	});

	test("only admins and registrars can merge", async () => {
		await expect(
			previewStudentProfileMerge(context({}, "Accountant"), {
				primaryStudentId: "a",
				duplicateStudentIds: ["b"],
			}),
		).rejects.toThrow("admin or registrar");
	});

	test("moves a copy without a term sheet onto the primary record", async () => {
		const calls: Array<[string, any]> = [];
		const record = (model: string) => async (args: any) => {
			calls.push([model, args]);
			return { count: 1 };
		};
		const models = [
			"studentTermForm",
			"studentAssessmentRecord",
			"studentAssessmentRecordHistory",
			"financeCharge",
			"financePayment",
			"studentGuardians",
			"studentWithdrawal",
			"studentImportJobRow",
			"enrollmentApplication",
			"studentSessionForm",
			"financePaymentImportJobRow",
		];
		const tx: any = {
			$queryRaw: async () => [],
			students: {
				findMany: async () => [
					student("a", ["term-1"], ["session-1"]),
					student("b", [], ["session-1"]),
				],
				update: async (args: any) => {
					calls.push(["students.update", args]);
					return {};
				},
			},
			notificationContact: { findMany: async () => [] },
			activity: {
				create: async ({ data }: any) => {
					calls.push(["activity", data]);
					return {};
				},
			},
		};
		for (const model of models)
			tx[model] = {
				updateMany: record(model),
				update: record(`${model}.update`),
			};
		const db = {
			$transaction: async (callback: any) => callback(tx),
		};
		const result = await mergeStudentProfiles(context(db), {
			primaryStudentId: "a",
			duplicateStudentIds: ["b"],
		});
		expect(result.mergedStudentIds).toEqual(["b"]);
		expect(
			calls.find(([model]) => model === "financePayment")?.[1].data,
		).toEqual({ studentId: "a" });
		// The duplicate's session form is retired in favour of the primary's.
		expect(
			calls.find(
				([model, args]) =>
					model === "studentSessionForm" && args.data.deletedAt,
			)?.[1].where,
		).toEqual({ id: { in: ["b-session-1"] } });
		expect(
			calls.find(([model]) => model === "students.update")?.[1].where,
		).toEqual({ id: "b" });
		expect(calls.find(([model]) => model === "activity")?.[1]).toMatchObject({
			type: "student_profiles_merged",
			subjectId: "a",
		});
	});
});

describe("student profile merge with a shared term", () => {
	test("moves charges to the kept sheet and archives the other", async () => {
		const calls: Array<[string, any]> = [];
		const tx: any = {
			$queryRaw: async () => [],
			students: {
				findMany: async () => [
					student("a", ["term-1"], ["session-1"], { results: 3 }),
					student("b", ["term-1"], ["session-1"], { charges: 1 }),
				],
				update: async () => ({}),
			},
			notificationContact: { findMany: async () => [] },
			activity: {
				create: async ({ data }: any) => {
					calls.push(["activity", data]);
					return {};
				},
			},
		};
		for (const model of [
			"studentTermForm",
			"studentAssessmentRecord",
			"studentAssessmentRecordHistory",
			"financeCharge",
			"financePayment",
			"studentGuardians",
			"studentWithdrawal",
			"studentImportJobRow",
			"enrollmentApplication",
			"studentSessionForm",
			"financePaymentImportJobRow",
		])
			tx[model] = {
				updateMany: async (args: any) => {
					calls.push([model, args]);
					return { count: 1 };
				},
				update: async () => ({}),
			};
		await mergeStudentProfiles(
			context({ $transaction: async (callback: any) => callback(tx) }),
			{
				primaryStudentId: "a",
				duplicateStudentIds: ["b"],
				keepTermForms: { "term-1": "b-term-1" },
				acceptArchive: true,
			},
		);
		const charge = calls.find(([model]) => model === "financeCharge")?.[1];
		expect(charge.where.studentTermFormId).toEqual({ in: ["a-term-1"] });
		expect(charge.data).toEqual({
			studentTermFormId: "b-term-1",
			classroomDepartmentId: "b-class",
		});
		const archived = calls.find(
			([model, args]) => model === "studentTermForm" && args.data.deletedAt,
		)?.[1];
		expect(archived.where.id).toEqual({ in: ["a-term-1"] });
	});
});
