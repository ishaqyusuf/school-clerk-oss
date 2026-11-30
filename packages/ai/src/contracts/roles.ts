/** Roles admitted to the Assistant. Each still needs the school's allowedRoles grant. */
export const ASSISTANT_RELEASED_ROLES = [
	"Admin",
	"Registrar",
	"Accountant",
	"Teacher",
] as const;
export type AssistantReleasedRole = (typeof ASSISTANT_RELEASED_ROLES)[number];

export function isAssistantReleasedRole(
	role: string | null | undefined,
): role is AssistantReleasedRole {
	return Boolean(
		role && (ASSISTANT_RELEASED_ROLES as readonly string[]).includes(role),
	);
}
