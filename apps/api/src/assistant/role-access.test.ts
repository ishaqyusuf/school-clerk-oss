import { describe, expect, mock, test } from "bun:test";
import { MODULE_IDS } from "@school-clerk/utils/module-config";
import type { TRPCContext } from "../trpc/init";

process.env.DATABASE_URL ??= "postgresql://test:test@127.0.0.1:5432/test";
process.env.BETTER_AUTH_SECRET ??= "role-access-test-secret";

// Conversation ownership has its own tests; these cover role policy only.
const assistantQueries = await import("@school-clerk/db/assistant");
mock.module("@school-clerk/db/assistant", () => ({
	...assistantQueries,
	hasAssistantConversationAccess: async () => true,
}));

const { resolveAssistantActor } = await import("./actor");
const { buildAssistantTools } = await import("./tools");
const { decideProposal } = await import("./proposals");
const { assertProposalInRoleScope } = await import("./role-scope");

const schoolId = "school";
const sessionId = "session";
const termId = "term";
const assignedSubject = "subject-assigned";
const otherSubject = "subject-other";

type Proposal = {
	id: string;
	toolName: string;
	status: string;
	payload: Record<string, unknown>;
	token: string;
	conversationId: string;
	sessionId: string;
	termId: string;
	expiresAt: Date;
	revision: string;
	summary: string;
	result: unknown;
};

function fakeDb(
	role: string,
	options: {
		allowedRoles?: string[];
		proposal?: Proposal;
	} = {},
) {
	const updates: unknown[] = [];
	const db = {
		session: { findFirst: async () => ({ id: "login" }) },
		user: {
			findFirst: async () => ({
				id: "user",
				email: "teacher@ishaq.qa.test",
				name: "QA User",
				role,
				saasAccountId: "account",
			}),
		},
		schoolProfile: {
			findFirst: async () => ({
				id: schoolId,
				institutionType: "K12",
				moduleConfiguration: {
					version: 1,
					revision: 0,
					enabledModules: [...MODULE_IDS],
					entitledModules: [...MODULE_IDS],
				},
			}),
		},
		schoolSession: { findFirst: async () => ({ id: sessionId }) },
		sessionTerm: { findFirst: async () => ({ id: termId }) },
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
				systemPromptExtra: null,
			}),
		},
		staffProfile: { findFirst: async () => ({ id: "staff" }) },
		// One assigned subject keeps the teacher scope deterministic.
		staffTermProfile: {
			findFirst: async () => ({
				id: "staff-term",
				academicAccessGrants: [],
				classroomsProfiles: [],
			}),
		},
		staffSubject: {
			findMany: async () => [
				{
					departmentSubjectId: assignedSubject,
					departmentSubject: { classRoomDepartmentId: "class-assigned" },
				},
			],
		},
		classRoomDepartment: { findMany: async () => [] },
		departmentSubject: { findMany: async () => [] },
		assistantRun: { findFirst: async () => ({ id: "run" }) },
		assistantActionProposal: {
			findFirst: async () => options.proposal ?? null,
			updateMany: async (input: unknown) => {
				updates.push(input);
				return { count: 1 };
			},
			update: async (input: unknown) => {
				updates.push(input);
				return {};
			},
		},
		$queryRaw: async () => [],
	};
	const ctx = {
		db,
		profile: {
			schoolId,
			sessionId,
			termId,
			authSessionId: "login",
		},
		currentUser: { id: "user", role },
	} as unknown as TRPCContext;
	return { ctx, db, updates };
}

function proposal(toolName: string, payload: Record<string, unknown> = {}) {
	return {
		id: "proposal",
		toolName,
		status: "pending",
		payload,
		token: "token",
		conversationId: "conversation",
		sessionId,
		termId,
		expiresAt: new Date(Date.now() + 60_000),
		revision: "revision",
		summary: "Pending action",
		result: null,
	};
}

describe("assistant role admission", () => {
	test("each released role gets only its own tools", async () => {
		const registrar = await resolveAssistantActor(fakeDb("Registrar").ctx);
		expect(registrar.availableTools).toContain("prepareStudentRegistration");
		expect(registrar.availableTools).toContain("enrollStudent");
		expect(registrar.availableTools).not.toContain("prepareStudentCollection");
		expect(registrar.availableTools).not.toContain("readSchoolCollections");
		expect(registrar.teacherScope).toBeNull();

		const accountant = await resolveAssistantActor(fakeDb("Accountant").ctx);
		expect(accountant.availableTools).toContain("prepareStudentCollection");
		expect(accountant.availableTools).toContain("readSchoolCollections");
		expect(accountant.availableTools).not.toContain(
			"prepareStudentRegistration",
		);
		expect(accountant.availableTools).not.toContain("recordAssessmentScores");

		const teacher = await resolveAssistantActor(fakeDb("Teacher").ctx);
		expect(teacher.availableTools).toContain("recordAssessmentScores");
		expect(teacher.availableTools).toContain("getStudentAttendanceHistory");
		expect(teacher.availableTools).toContain("getTeacherWorkspaceSummary");
		// staff.read is shared with HR, but Teachers don't browse the staff list.
		expect(teacher.availableTools).not.toContain("searchStaffMembers");
		expect(teacher.availableTools).not.toContain("prepareStudentCollection");
		expect(teacher.availableTools).not.toContain("enrollStudent");
		expect(teacher.teacherScope).toEqual({
			classroomDepartmentIds: ["class-assigned"],
			departmentSubjectIds: [assignedSubject],
		});
	});

	test("refuses roles the school or the release has not turned on", async () => {
		await expect(
			resolveAssistantActor(
				fakeDb("Teacher", { allowedRoles: ["Admin", "Registrar"] }).ctx,
			),
		).rejects.toThrow("isn't turned on for your role");
		await expect(resolveAssistantActor(fakeDb("Staff").ctx)).rejects.toThrow(
			"not available for your role",
		);
		// School settings stay with administrators.
		await expect(
			resolveAssistantActor(fakeDb("Registrar").ctx, true),
		).rejects.toThrow("Only administrators");
	});
});

describe("refused tools", () => {
	test("a Registrar is never given finance tools and cannot run one", async () => {
		const { ctx } = fakeDb("Registrar");
		const actor = await resolveAssistantActor(ctx);
		const built = await buildAssistantTools(ctx, actor, "run", "conversation");
		const names = Object.keys(built.tools);
		expect(names).toContain("prepareStudentRegistration");
		expect(names).toContain("searchStudents");
		expect(names).not.toContain("prepareStudentCollection");
		expect(names).not.toContain("receiveStudentPayment");
		expect(names).not.toContain("readSchoolCollections");
		await expect(
			built.assertAccess("prepareStudentCollection"),
		).rejects.toThrow("no longer available");
	});

	test("an Accountant cannot run enrollment tools", async () => {
		const { ctx } = fakeDb("Accountant");
		const actor = await resolveAssistantActor(ctx);
		const built = await buildAssistantTools(ctx, actor, "run", "conversation");
		expect(Object.keys(built.tools)).not.toContain("enrollStudent");
		expect(Object.keys(built.tools)).not.toContain(
			"prepareStudentRegistration",
		);
		await expect(built.assertAccess("enrollStudent")).rejects.toThrow(
			"no longer available",
		);
	});
});

describe("refused approvals", () => {
	test("a Teacher cannot approve a payment proposal", async () => {
		const { ctx, updates } = fakeDb("Teacher", {
			proposal: proposal("receiveStudentPayment"),
		});
		await expect(
			decideProposal(ctx, {
				proposalId: "proposal",
				approve: true,
				requestId: crypto.randomUUID(),
			}),
		).rejects.toThrow("isn't available for the Teacher role");
		expect(updates).toEqual([]);
	});

	test("a Teacher cannot approve scores for a subject outside their classes", async () => {
		const { ctx, updates } = fakeDb("Teacher", {
			proposal: proposal("recordAssessmentScores", {
				resolvedDepartmentSubjectId: otherSubject,
			}),
		});
		await expect(
			decideProposal(ctx, {
				proposalId: "proposal",
				approve: true,
				requestId: crypto.randomUUID(),
			}),
		).rejects.toThrow("no longer assigned to you");
		expect(updates).toEqual([]);
	});

	test("the in-transaction approval check refuses a removed assignment", async () => {
		const pending = proposal("recordAssessmentScores", {
			resolvedDepartmentSubjectId: otherSubject,
		});
		const { ctx, db, updates } = fakeDb("Teacher", { proposal: pending });
		const actor = await resolveAssistantActor(ctx);
		const built = await buildAssistantTools(ctx, actor, "run", "conversation", {
			id: pending.id,
			toolName: pending.toolName,
			token: pending.token,
		});
		await expect(
			built.deps.consumeConfirmation(db as never, {
				token: pending.token,
				payload: {} as never,
				runId: "run",
			}),
		).rejects.toThrow("no longer assigned to you");
		expect(updates).toEqual([]);
	});

	test("the scope check admits an assigned subject", () => {
		expect(() =>
			assertProposalInRoleScope(
				{
					role: "Teacher",
					availableTools: ["recordAssessmentScores"],
					teacherScope: {
						classroomDepartmentIds: ["class-assigned"],
						departmentSubjectIds: [assignedSubject],
					},
				},
				"recordAssessmentScores",
				{ resolvedDepartmentSubjectId: assignedSubject },
			),
		).not.toThrow();
	});
});

describe("role discovery", () => {
	test("staff get a role guide and an out-of-role note; Admin does not", async () => {
		const { assistantRoleGuide } = await import("@school-clerk/ai");
		const { ctx } = fakeDb("Registrar");
		const actor = await resolveAssistantActor(ctx);
		const guide = assistantRoleGuide(actor.role, actor.capabilities);
		expect(guide.prepare.map((item) => item.label)).toContain(
			"Register a new student",
		);
		expect(guide.unavailable.map((area) => area.key)).toContain("finance");
		expect(
			guide.unavailable.find((area) => area.key === "finance")?.ownerRoles,
		).toEqual(["Admin", "Accountant"]);

		const built = await buildAssistantTools(ctx, actor, "run", "conversation");
		const notice = built.tools.roleAccessNotice;
		expect(notice).toBeDefined();
		const output = (await notice?.execute?.(
			{ area: "finance", request: "Record ₦15,000 tuition for Aisha Bello" },
			{ toolCallId: "call", messages: [] },
		)) as { status: string; data: { ownerRoles: string[] } };
		expect(output.status).toBe("denied");
		expect(output.data.ownerRoles).toEqual(["Admin", "Accountant"]);

		const admin = fakeDb("Admin");
		const adminActor = await resolveAssistantActor(admin.ctx);
		const adminTools = await buildAssistantTools(
			admin.ctx,
			adminActor,
			"run",
			"conversation",
		);
		expect(adminTools.tools.roleAccessNotice).toBeUndefined();
		expect(
			assistantRoleGuide("Admin", adminActor.capabilities).unavailable,
		).toEqual([]);
	});
});
