import {
	assistantRoleGuide,
	assistantUnavailableAreas,
	type AssistantRestrictedArea,
} from "@school-clerk/ai";
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import type { AssistantActor } from "./actor";

export const roleAccessNoticeToolName = "roleAccessNotice";

/**
 * A read-only note shown when a staff member asks for work outside their role.
 * It never reaches records; the server already withholds the tools themselves.
 */
export function buildRoleTools(
	actor: Pick<AssistantActor, "role" | "capabilities">,
): ToolSet {
	if (!actor.role || actor.role === "Admin") return {};
	const areas = assistantUnavailableAreas(actor.role);
	if (!areas.length) return {};
	const keys = areas.map((area) => area.key) as [
		AssistantRestrictedArea,
		...AssistantRestrictedArea[],
	];
	const guide = assistantRoleGuide(actor.role, actor.capabilities);
	return {
		[roleAccessNoticeToolName]: tool({
			description: `Show that a request is outside the ${actor.role} role. Use instead of answering when the user asks for: ${areas
				.map((area) => `${area.key} (${area.label})`)
				.join(", ")}. Then stop; do not attempt the request. Reply in the language the user wrote in.`,
			inputSchema: z.object({
				area: z.enum(keys),
				request: z
					.string()
					.max(160)
					.describe(
						"The user's request quoted verbatim in the language they wrote it; never translate",
					),
			}),
			execute: async ({ area, request }) => {
				const match = areas.find((item) => item.key === area) ?? areas[0];
				return {
					status: "denied",
					toolId: roleAccessNoticeToolName,
					toolVersion: 1,
					data: {
						kind: "role_access",
						role: actor.role,
						request,
						area: match?.label ?? area,
						ownerRoles: match?.ownerRoles ?? ["Admin"],
						alternatives: [...guide.lookUp, ...guide.prepare].slice(0, 2),
					},
					observedAt: new Date().toISOString(),
					sources: [],
					invalidationTags: [],
				};
			},
		}),
	};
}
