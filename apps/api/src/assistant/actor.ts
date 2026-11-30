import type { TRPCContext } from "../trpc/init";
import { getAuthSessionWhere } from "../trpc/init";
import {
	getModuleAccessActor,
	getSchoolModuleConfiguration,
	resolveStaffAcademicAccess,
	type Database,
} from "@school-clerk/db";
import {
	getAllowedCapabilities,
	getSchoolAiAvailableToolNames,
	getAssistantAllowedRoles,
	isAssistantReleasedRole,
	type AssistantTeacherScope,
} from "@school-clerk/ai";
import {
	assertModuleAccess,
	resolveModuleAccess,
} from "@school-clerk/utils/module-config";
import { TRPCError } from "@trpc/server";

type TeacherScopeTables =
	| "staffProfile"
	| "staffTermProfile"
	| "staffSubject"
	| "classRoomDepartment"
	| "departmentSubject";

export async function resolveAssistantActor(
	ctx: TRPCContext,
	settingsRecovery = false,
	db: Pick<
		TRPCContext["db"],
		| "user"
		| "session"
		| "schoolProfile"
		| "schoolModuleConfiguration"
		| "schoolAssistantConfig"
		| "schoolSession"
		| "sessionTerm"
		| TeacherScopeTables
	> = ctx.db,
) {
	const { schoolId, authSessionId } = ctx.profile;
	const userId = ctx.currentUser?.id;
	if (!schoolId || !authSessionId || !userId)
		throw new TRPCError({ code: "UNAUTHORIZED" });
	// Browser tRPC carries the bearer token; server routes carry the session ID.
	// Resolve both through the same live-session predicate before membership checks.
	const login = await db.session.findFirst({
		where: { ...getAuthSessionWhere(authSessionId), userId },
		select: { id: true },
	});
	if (!login) throw new TRPCError({ code: "UNAUTHORIZED" });
	const user = await getModuleAccessActor(db, userId, login.id);
	// Settings recovery stays Admin-only; chat admits each released staff role.
	if (
		!user?.saasAccountId ||
		!(settingsRecovery ? user.role === "Admin" : isAssistantReleasedRole(user.role))
	)
		throw new TRPCError({
			code: "FORBIDDEN",
			message: settingsRecovery
				? "Only administrators can change Assistant settings."
				: "Assistant is not available for your role.",
		});
	const school = await getSchoolModuleConfiguration(db, {
		schoolId,
		accountId: user.saasAccountId,
	});
	if (!school) throw new TRPCError({ code: "FORBIDDEN" });
	const access = resolveModuleAccess(school.moduleConfiguration);
	if (!settingsRecovery) {
		try {
			assertModuleAccess(school.moduleConfiguration, ["AI_ASSISTANT"]);
		} catch {
			throw new TRPCError({
				code: "FORBIDDEN",
				message: "Assistant is unavailable for this school.",
			});
		}
	}

	if (!settingsRecovery) {
		if (
			ctx.profile.sessionId &&
			!(await db.schoolSession.findFirst({
				where: { id: ctx.profile.sessionId, schoolId, deletedAt: null },
				select: { id: true },
			}))
		)
			throw new TRPCError({
				code: "FORBIDDEN",
				message: "The academic session is unavailable.",
			});
		if (
			ctx.profile.termId &&
			(!ctx.profile.sessionId ||
				!(await db.sessionTerm.findFirst({
					where: {
						id: ctx.profile.termId,
						schoolId,
						sessionId: ctx.profile.sessionId,
						deletedAt: null,
					},
					select: { id: true },
				})))
		)
			throw new TRPCError({
				code: "FORBIDDEN",
				message: "The academic term is unavailable.",
			});
	}
	const config = await db.schoolAssistantConfig.findFirst({
		where: { schoolProfileId: schoolId, deletedAt: null },
	});
	if (!settingsRecovery && !config?.enabled)
		throw new TRPCError({
			code: "FORBIDDEN",
			message:
				"Assistant is disabled. An administrator can enable it in Assistant settings.",
		});
	if (
		!settingsRecovery &&
		!getAssistantAllowedRoles(config).includes(
			user.role as ReturnType<typeof getAssistantAllowedRoles>[number],
		)
	)
		throw new TRPCError({
			code: "FORBIDDEN",
			message:
				"Assistant isn't turned on for your role yet. Ask an administrator to allow it in Assistant settings.",
		});
	const capabilities = config
		? getAllowedCapabilities({ role: user.role, config, moduleAccess: access })
		: [];
	const teacherScope =
		user.role === "Teacher" && !settingsRecovery
			? await resolveTeacherScope(db, {
					schoolId,
					email: user.email,
					sessionId: ctx.profile.sessionId ?? null,
					termId: ctx.profile.termId ?? null,
				})
			: null;
	return {
		authSessionId: login.id,
		schoolId,
		userId,
		userName: user.name ?? user.role ?? "Staff",
		role: user.role,
		sessionId: ctx.profile.sessionId ?? null,
		termId: ctx.profile.termId ?? null,
		moduleAccess: access,
		config,
		capabilities,
		availableTools: getSchoolAiAvailableToolNames(
			access,
			capabilities,
			user.role,
		),
		teacherScope,
	};
}

/** Classes and subjects a Teacher is assigned for the active term; empty when unlinked. */
async function resolveTeacherScope(
	db: Pick<TRPCContext["db"], TeacherScopeTables>,
	input: {
		schoolId: string;
		email: string | null;
		sessionId: string | null;
		termId: string | null;
	},
): Promise<AssistantTeacherScope> {
	const empty = { classroomDepartmentIds: [], departmentSubjectIds: [] };
	if (!input.email || !input.sessionId || !input.termId) return empty;
	const staff = await db.staffProfile.findFirst({
		where: {
			schoolProfileId: input.schoolId,
			deletedAt: null,
			email: { equals: input.email, mode: "insensitive" },
		},
		select: { id: true },
	});
	if (!staff) return empty;
	const access = await resolveStaffAcademicAccess({
		// Reads only TeacherScopeTables, which transactions also provide.
		db: db as unknown as Database,
		staffProfileId: staff.id,
		schoolProfileId: input.schoolId,
		schoolSessionId: input.sessionId,
		sessionTermId: input.termId,
	});
	return {
		classroomDepartmentIds: access.classRoomDepartmentIds,
		departmentSubjectIds: access.departmentSubjectIds,
	};
}
export type AssistantActor = Awaited<ReturnType<typeof resolveAssistantActor>>;
