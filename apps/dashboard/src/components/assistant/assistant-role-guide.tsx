"use client";
import { Button } from "@school-clerk/ui/button";
import { Lock } from "lucide-react";
import { useQuickAssistantStore } from "@/store/quick-assistant";

type StarterPrompt = { label: string; prompt: string };
export type AssistantRoleGuideData = {
	role: string | null;
	lookUp: StarterPrompt[];
	prepare: StarterPrompt[];
	unavailable: { label: string; ownerRoles: string[] }[];
};

function roleList(roles: readonly string[]) {
	const named = roles.map((role) =>
		role === "Admin"
			? "an Admin"
			: `a${/^[AEIOU]/.test(role) ? "n" : ""} ${role}`,
	);
	if (named.length <= 1) return named[0] ?? "an Admin";
	return `${named.slice(0, -1).join(", ")} or ${named.at(-1)}`;
}

export function fillComposer(prompt: string) {
	useQuickAssistantStore.getState().set({ draft: prompt });
	requestAnimationFrame(() => {
		const composer = document.querySelector<HTMLTextAreaElement>(
			"[data-assistant-composer]",
		);
		composer?.focus();
		composer?.setSelectionRange(prompt.length, prompt.length);
	});
}

function PromptGroup({
	title,
	prompts,
}: {
	title: string;
	prompts: StarterPrompt[];
}) {
	if (!prompts.length) return null;
	return (
		<div className="space-y-2">
			<p className="text-xs font-medium text-muted-foreground">{title}</p>
			<div className="flex flex-wrap gap-2">
				{prompts.map((item) => (
					<Button
						key={item.label}
						type="button"
						variant="outline"
						size="sm"
						className="min-h-9"
						onClick={() => fillComposer(item.prompt)}
					>
						{item.label}
					</Button>
				))}
			</div>
		</div>
	);
}

/** Empty-state guide: what this role can look up and prepare, and what it can't. */
export function AssistantRoleGuideCard({
	guide,
}: {
	guide: AssistantRoleGuideData;
}) {
	const isStaff = guide.role && guide.role !== "Admin";
	if (!guide.lookUp.length && !guide.prepare.length)
		return (
			<p className="mt-6 text-sm text-muted-foreground">
				No Assistant actions are turned on for your role yet. Ask an
				administrator.
			</p>
		);
	return (
		<section
			aria-label="What the Assistant can do for you"
			className="mt-6 max-w-xl space-y-4 rounded-lg border p-4"
		>
			<p className="text-sm font-medium">
				What I can do for you
				{isStaff ? (
					<span className="text-muted-foreground"> · {guide.role}</span>
				) : null}
			</p>
			<PromptGroup title="Look up" prompts={guide.lookUp} />
			<PromptGroup title="Prepare for your review" prompts={guide.prepare} />
			{isStaff && guide.unavailable.length ? (
				<p className="flex gap-2 border-t pt-3 text-xs leading-5 text-muted-foreground">
					<Lock aria-hidden className="mt-0.5 size-3.5 shrink-0" />
					<span>
						Not for your role:{" "}
						{guide.unavailable.map((area, index) => (
							<span key={area.label}>
								{index ? "; " : ""}
								{area.label} — ask {roleList(area.ownerRoles)}
							</span>
						))}
					</span>
				</p>
			) : null}
		</section>
	);
}

export type AssistantRoleNoticeData = {
	kind: "role_access";
	role: string | null;
	request: string;
	area: string;
	ownerRoles: string[];
	alternatives: StarterPrompt[];
};

export function parseRoleNotice(
	value: unknown,
): AssistantRoleNoticeData | null {
	const data = value as Partial<AssistantRoleNoticeData> | null;
	if (!data || data.kind !== "role_access" || !Array.isArray(data.ownerRoles))
		return null;
	return {
		kind: "role_access",
		role: typeof data.role === "string" ? data.role : null,
		request: typeof data.request === "string" ? data.request : "",
		area: typeof data.area === "string" ? data.area : "This request",
		ownerRoles: data.ownerRoles.filter(
			(role): role is string => typeof role === "string",
		),
		alternatives: Array.isArray(data.alternatives)
			? data.alternatives.filter(
					(item): item is StarterPrompt =>
						typeof item?.label === "string" && typeof item?.prompt === "string",
				)
			: [],
	};
}

/** In-thread note for a request the signed-in role can't make. */
export function AssistantRoleNotice({
	data,
}: { data: AssistantRoleNoticeData }) {
	return (
		<div role="note" className="space-y-3 rounded-lg border bg-muted/40 p-4">
			<div className="flex gap-2">
				<Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
				<div className="min-w-0 space-y-1">
					<p className="text-sm font-medium">Not available for your role</p>
					<p className="text-sm text-muted-foreground">
						{data.role ? `${data.role}s can't handle ` : "You can't handle "}
						{data.area} here. Ask {roleList(data.ownerRoles)}.
					</p>
					{data.request ? (
						<p className="truncate text-xs text-muted-foreground" dir="auto">
							You asked: {data.request}
						</p>
					) : null}
				</div>
			</div>
			{data.alternatives.length ? (
				<div className="flex flex-wrap gap-2 pl-6">
					{data.alternatives.map((item) => (
						<Button
							key={item.label}
							type="button"
							variant="outline"
							size="sm"
							className="min-h-9"
							onClick={() => fillComposer(item.prompt)}
						>
							{item.label}
						</Button>
					))}
				</div>
			) : null}
		</div>
	);
}
