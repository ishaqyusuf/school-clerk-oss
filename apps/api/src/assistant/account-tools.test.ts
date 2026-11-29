import { expect, test } from "bun:test";
import type { TRPCContext } from "../trpc/init";
import type { AssistantActor } from "./actor";

process.env.DATABASE_URL ??= "postgresql://test:test@127.0.0.1:5432/test";
const { buildAccountTools } = await import("./account-tools");

const schoolId = "school";
const sessionId = "session";
const termId = "term";
const enrollment = {
	registrationReviewStatus: "APPROVED",
	classroomDepartment: {
		schoolProfileId: schoolId,
		deletedAt: null,
		departmentName: null,
		classRoom: {
			name: "تمهيدي أ",
			schoolProfileId: schoolId,
			schoolSessionId: sessionId,
			deletedAt: null,
		},
	},
};
function student(id: string, termForms: (typeof enrollment)[] = []) {
	return {
		id,
		name: "آدم",
		surname: "الاختبار",
		otherName: null,
		termForms,
		withdrawals: [],
	};
}

function fixture(people: ReturnType<typeof student>[]) {
	const searches: string[] = [];
	const proposals: unknown[] = [];
	const actor = {
		schoolId,
		sessionId,
		termId,
		userId: "admin",
		availableTools: ["prepareStudentCollection", "prepareStudentRegistration"],
	} as AssistantActor;
	const ctx = {
		profile: {},
		db: {
			students: {
				findMany: async ({
					where,
				}: {
					where: {
						schoolProfileId: string;
						termForms?: { some: { sessionTermId: string } };
					};
				}) => {
					expect(where.schoolProfileId).toBe(schoolId);
					if (where.termForms) {
						expect(where.termForms.some.sessionTermId).toBe(termId);
						searches.push("roster");
						return people.filter((record) => record.termForms.length > 0);
					}
					searches.push("directory");
					return people;
				},
			},
			assistantActionProposal: {
				upsert: async ({
					create,
				}: { create: { id: string; expiresAt: Date } }) => {
					proposals.push(create);
					return create;
				},
			},
		},
	} as unknown as TRPCContext;
	const tools = buildAccountTools(
		ctx,
		actor,
		"chat",
		"run",
		async (toolName) => {
			expect(actor.availableTools).toContain(toolName);
		},
		[],
	);
	return {
		searches,
		proposals,
		run: async (toolName: string, input: unknown) => {
			const execute = tools[toolName]?.execute;
			if (!execute) throw new Error("Missing test tool");
			return execute(input, { toolCallId: "test", messages: [] });
		},
	};
}

const name = "آدم الاختبار";
const row = { name, amount: 3000 };

test("an enrolled student is shown first even when the school has an unenrolled namesake", async () => {
	const { run, searches } = fixture([
		student("unenrolled"),
		student("enrolled", [enrollment]),
	]);
	expect(
		await run("prepareStudentCollection", { students: [row] }),
	).toMatchObject({
		data: {
			card: {
				action: "student_payment",
				matches: [
					[
						{
							id: "enrolled",
							enrollment: "enrolled",
							detail: "تمهيدي أ",
							exactName: true,
						},
					],
				],
			},
		},
	});
	expect(searches).toEqual(["roster"]);
});

test("tuition falls back to the directory and preserves an unenrolled student's identity", async () => {
	const { run, searches } = fixture([student("existing")]);
	expect(
		await run("prepareStudentCollection", { students: [row] }),
	).toMatchObject({
		data: {
			card: {
				action: "student_payment",
				students: [{ name, amount: 3000, paidForTermId: termId }],
				matches: [[{ id: "existing", enrollment: "not_enrolled" }]],
			},
		},
	});
	expect(searches).toEqual(["roster", "directory"]);
});

test("a missing tuition payer is offered enrollment review without an automatic registration draft", async () => {
	const { run, searches } = fixture([]);
	expect(
		await run("prepareStudentCollection", { students: [row] }),
	).toMatchObject({
		data: {
			card: { action: "student_payment", matches: [[]], canEnroll: true },
		},
	});
	expect(searches).toEqual(["roster", "directory"]);
});

test("an unmatched Arabic form fee prepares new admission and keeps the amount for review", async () => {
	const { run, searches, proposals } = fixture([]);
	expect(
		await run("prepareStudentCollection", {
			students: [
				{ name, fee: "استمارة القبول", amount: 1000 },
				{ ...row, fee: "Tuition" },
			],
			transferTotal: 4000,
			date: "2026-11-28",
		}),
	).toMatchObject({
		data: {
			card: {
				action: "register_student",
				name,
				admissionType: "NEW_ADMISSION",
				date: "2026-11-28",
				fees: [
					{ name: "استمارة القبول", amount: 1000 },
					{ name: "Tuition", amount: 3000 },
				],
			},
		},
	});
	expect(searches).toEqual(["directory", "roster", "directory"]);
	expect(proposals).toEqual([]);
});

test("an admission payment for a known student keeps their existing profile", async () => {
	const { run, searches } = fixture([student("existing", [enrollment])]);
	expect(
		await run("prepareStudentRegistration", {
			name,
			fees: [{ name: "Admission form", amount: 1000 }],
		}),
	).toMatchObject({
		data: {
			card: {
				action: "student_payment",
				students: [{ fee: "Admission form", amount: 1000 }],
				matches: [[{ id: "existing" }]],
			},
		},
	});
	expect(searches).toEqual(["directory"]);
});

test("an admission fee shows both on-roster and directory namesakes for explicit selection", async () => {
	const { run, searches } = fixture([
		student("enrolled", [enrollment]),
		student("not-enrolled"),
	]);
	expect(
		await run("prepareStudentCollection", {
			students: [{ ...row, fee: "admission fee", amount: 1000 }],
		}),
	).toMatchObject({
		data: {
			card: {
				action: "student_payment",
				matches: [[{ id: "enrolled" }, { id: "not-enrolled" }]],
			},
		},
	});
	expect(searches).toEqual(["directory"]);
});
