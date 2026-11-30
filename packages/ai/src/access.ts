import type { SchoolAssistantConfig } from "@school-clerk/db";
import type { ResolvedModuleAccess } from "@school-clerk/utils/module-config";
import {
	aiCapabilities,
	aiCapabilityMap,
	type AiCapabilityKey,
} from "./capabilities";
import { safeJsonParse } from "./schemas";
import { hasSchoolAiCapabilityModules } from "./tools/module-policy";
import {
	ASSISTANT_RELEASED_ROLES,
	isAssistantReleasedRole,
} from "./contracts/roles";
export { ASSISTANT_RELEASED_ROLES, isAssistantReleasedRole };
const DEFAULT_ALLOWED_ROLES = ["Admin"];
/** Roles this school has turned the Assistant on for. Admin is always included. */
export function getAssistantAllowedRoles(config: Pick<SchoolAssistantConfig, "allowedRoles"> | null) {
	const roles = safeJsonParse<string[]>(config?.allowedRoles, DEFAULT_ALLOWED_ROLES);
	return ASSISTANT_RELEASED_ROLES.filter(
		(role) => role === "Admin" || (Array.isArray(roles) && roles.includes(role)),
	);
}
export function getAllowedCapabilities({
	role,
	config,
	moduleAccess,
}: {
	role: string | null;
	config: SchoolAssistantConfig;
	moduleAccess: ResolvedModuleAccess;
}) {
	const allowedRoles = safeJsonParse<string[]>(
		config.allowedRoles,
		DEFAULT_ALLOWED_ROLES,
	);
	const enabledCapabilities = safeJsonParse<AiCapabilityKey[]>(
		config.enabledCapabilities,
		aiCapabilities.map((cap) => cap.key),
	);
	const disabledCapabilities = new Set(
		safeJsonParse<AiCapabilityKey[]>(config.disabledCapabilities, []),
	);

	if (
		!config.enabled ||
		!role ||
		!isAssistantReleasedRole(role) ||
		!allowedRoles.includes(role)
	) {
		return [] as AiCapabilityKey[];
	}

	return enabledCapabilities.filter((key) => {
		const capability = aiCapabilityMap[key];
		return (
			capability &&
			hasSchoolAiCapabilityModules(key, moduleAccess) &&
			!disabledCapabilities.has(key) &&
			capability.roles.includes(role)
		);
	});
}

export function isCapabilityAllowed({
	role,
	config,
	capability,
	moduleAccess,
}: {
	role: string | null;
	config: SchoolAssistantConfig;
	capability: AiCapabilityKey;
	moduleAccess: ResolvedModuleAccess;
}) {
	return getAllowedCapabilities({ role, config, moduleAccess }).includes(
		capability,
	);
}
