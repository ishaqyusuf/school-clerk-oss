import { type AiCapabilityKey, aiCapabilities } from "./capabilities";
import { ASSISTANT_RELEASED_ROLES } from "./access";

export type AssistantStarterPrompt = {
	capability: AiCapabilityKey;
	label: string;
	prompt: string;
};

export type AssistantUnavailableArea = {
	key: AssistantRestrictedArea;
	label: string;
	ownerRoles: string[];
};

export type AssistantRoleGuide = {
	role: string | null;
	lookUp: AssistantStarterPrompt[];
	prepare: AssistantStarterPrompt[];
	unavailable: AssistantUnavailableArea[];
};

const lookUpPrompts: AssistantStarterPrompt[] = [
	{
		capability: "students.read",
		label: "Find a student",
		prompt: "Find the student ",
	},
	{
		capability: "staff.read",
		label: "My classes this term",
		prompt: "Summarize my classes this term",
	},
	{
		capability: "attendance.read",
		label: "Check a student's attendance",
		prompt: "Show attendance for ",
	},
	{
		capability: "finance.read",
		label: "Check a fee balance",
		prompt: "What does this student owe: ",
	},
	{
		capability: "finance.read",
		label: "Today's collections",
		prompt: "How much did we collect today?",
	},
	{
		capability: "assessments.read",
		label: "How did a class do?",
		prompt: "How did this class do this term: ",
	},
	{
		capability: "inventory.read",
		label: "Low-stock items",
		prompt: "Show low-stock items",
	},
	{
		capability: "parents.read",
		label: "Find a guardian",
		prompt: "Find the guardian of ",
	},
];

const preparePrompts: AssistantStarterPrompt[] = [
	{
		capability: "finance.write",
		label: "Record a fee payment",
		prompt: "Record a tuition payment of ",
	},
	{
		capability: "finance.write",
		label: "Pay a staff salary",
		prompt: "Pay salary to ",
	},
	{
		capability: "finance.write",
		label: "Record school spending",
		prompt: "Record an expense: ",
	},
	{
		capability: "students.enrollment",
		label: "Register a new student",
		prompt: "Register a new student named ",
	},
	{
		capability: "students.enrollment",
		label: "Move a student to another class",
		prompt: "Move this student to another class: ",
	},
	{
		capability: "assessments.write",
		label: "Record test scores",
		prompt: "Record test scores for ",
	},
	{
		capability: "inventory.write",
		label: "Issue an item",
		prompt: "Issue a book to ",
	},
];

/** Areas named when a role can't do something; owners come from capability roles. */
export const assistantRestrictedAreas = {
	finance: {
		label: "payments and fee balances",
		capabilities: ["finance.read", "finance.write"],
	},
	enrollment: {
		label: "registering and enrolling students",
		capabilities: ["students.enrollment"],
	},
	scores: {
		label: "recording scores",
		capabilities: ["assessments.write"],
	},
	inventory: {
		label: "inventory",
		capabilities: ["inventory.read", "inventory.write"],
	},
} as const satisfies Record<
	string,
	{ label: string; capabilities: readonly AiCapabilityKey[] }
>;
export type AssistantRestrictedArea = keyof typeof assistantRestrictedAreas;

function ownersOf(capabilities: readonly AiCapabilityKey[]) {
	return ASSISTANT_RELEASED_ROLES.filter((role) =>
		aiCapabilities.some(
			(capability) =>
				capabilities.includes(capability.key) &&
				(capability.roles as readonly string[]).includes(role),
		),
	);
}

/** Areas the role's policy excludes, independent of this school's settings. */
export function assistantUnavailableAreas(role: string | null) {
	return (
		Object.entries(assistantRestrictedAreas) as [
			AssistantRestrictedArea,
			(typeof assistantRestrictedAreas)[AssistantRestrictedArea],
		][]
	)
		.filter(([, area]) => {
			const owners = ownersOf(area.capabilities) as readonly string[];
			return !role || !owners.includes(role);
		})
		.map(([key, area]) => ({
			key,
			label: area.label,
			ownerRoles: [...ownersOf(area.capabilities)],
		}));
}

/** Starter prompts and role limits shown to the signed-in user. */
export function assistantRoleGuide(
	role: string | null,
	capabilities: readonly AiCapabilityKey[],
): AssistantRoleGuide {
	const allowed = (prompt: AssistantStarterPrompt) =>
		capabilities.includes(prompt.capability) &&
		// Teachers read their own classes through the workspace summary.
		!(role !== "Teacher" && prompt.label === "My classes this term");
	return {
		role,
		lookUp: lookUpPrompts.filter(allowed).slice(0, 3),
		prepare: preparePrompts.filter(allowed).slice(0, 3),
		unavailable: role === "Admin" ? [] : assistantUnavailableAreas(role),
	};
}

export function formatRoleList(roles: readonly string[]) {
	const named = roles.map((role) =>
		role === "Admin" ? "administrators" : `${role}s`,
	);
	if (named.length <= 1) return named[0] ?? "administrators";
	return `${named.slice(0, -1).join(", ")} and ${named.at(-1)}`;
}
