import { describe, expect, test } from "bun:test";
import {
	mergeStudentProfiles,
	previewStudentProfileMerge,
} from "./student-profile-merge";

function student(id: string, terms: string[], sessions: string[] = []) {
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
		expect(preview.conflicts).toHaveLength(1);
		expect(preview.conflicts[0]).toContain("both enrolled in 1446 · term-1");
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
	});
});
