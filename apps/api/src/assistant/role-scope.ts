import { TRPCError } from "@trpc/server";
import type { AssistantActor } from "./actor";

type ScopedActor = Pick<
	AssistantActor,
	"role" | "availableTools" | "teacherScope"
>;

/**
 * Rechecks a saved proposal against the approver's live role policy.
 * Runs at decision time and again inside the approval transaction.
 */
export function assertProposalInRoleScope(
	actor: ScopedActor,
	toolName: string,
	payload: unknown,
) {
	if (!actor.availableTools.includes(toolName))
		throw new TRPCError({
			code: "FORBIDDEN",
			message: `This action isn't available for the ${actor.role ?? "current"} role.`,
		});
	if (actor.teacherScope && toolName === "recordAssessmentScores") {
		const input = (payload ?? {}) as Record<string, unknown>;
		const subjectId = String(input.resolvedDepartmentSubjectId ?? "");
		if (!actor.teacherScope.departmentSubjectIds.includes(subjectId))
			throw new TRPCError({
				code: "FORBIDDEN",
				message: "This subject is no longer assigned to you.",
			});
	}
}
