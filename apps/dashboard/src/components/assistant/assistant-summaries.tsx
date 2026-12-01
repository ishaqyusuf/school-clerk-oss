"use client";
import { Button } from "@school-clerk/ui/button";
import { useIsMobile } from "@school-clerk/ui/hooks/use-mobile";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "@school-clerk/ui/sheet";
import { Switch } from "@school-clerk/ui/switch";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
	BellRing,
	CalendarClock,
	Check,
	History,
	Mail,
	Send,
} from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import type { RouterOutputs } from "@school-clerk/api/trpc/routers/_app";
import { useTRPC } from "@/trpc/client";
import { formatNaira } from "./assistant-owing";

type Outputs = RouterOutputs["assistant"]["summaries"];
type SummaryKind = Outputs["list"]["summaries"][number]["kind"];
type SummaryContent = NonNullable<Outputs["read"]["content"]>;

const summaryKinds = ["daily_collections", "weekly_collections"] as const;
const timeZoneLabel = "WAT · Africa/Lagos";

/** Card copy from Workshop direction 02; Registrars get the admissions variant. */
function kindCopy(
	kind: SummaryKind,
	sections: Outputs["list"]["sections"],
): { title: string; description: string } {
	const money = sections.collections || sections.owing;
	if (!money)
		return kind === "daily_collections"
			? {
					title: "Daily admissions",
					description: "New admissions with names and classes",
				}
			: {
					title: "This week's admissions",
					description: "Every Friday · admissions for the whole week",
				};
	return kind === "daily_collections"
		? {
				title: "Daily collections",
				description: sections.admissions
					? "Money in, staff payments, spending, new admissions and top unpaid balances"
					: "Money in, staff payments, spending and top unpaid balances",
			}
		: {
				title: "This week",
				description: "Every Friday · the same summary for the whole week",
			};
}

const deliveryTimes = Array.from({ length: 13 }, (_, index) => {
	const minutes = 15 * 60 + index * 30;
	const value = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
	const hour = Math.floor(minutes / 60) % 12 || 12;
	const label = `${hour}:${String(minutes % 60).padStart(2, "0")} ${minutes < 720 ? "am" : "pm"}`;
	return { value, label };
});

const plural = (count: number, one: string, many = `${one}s`) =>
	`${count.toLocaleString()} ${count === 1 ? one : many}`;

/** Headline tiles summary (Workshop direction 02). */
export function SummaryView({ content }: { content: SummaryContent }) {
	const scope = content.kind === "weekly_collections" ? "This week" : "Today";
	const { collections, admissions, owing } = content;
	const fees = collections?.collectionsByFee.slice(0, 5) ?? [];
	const topFee = fees[0]?.collected || 1;
	return (
		<div className="space-y-5">
			<div>
				<p className="text-xs text-muted-foreground">
					{content.schoolName} · {content.periodLabel}
				</p>
				<p className="mt-1 text-2xl font-semibold tabular-nums">
					{collections
						? collections.collected
							? formatNaira(collections.collected)
							: `No payments recorded ${scope.toLowerCase()}`
						: admissions
							? plural(admissions.count, "new admission")
							: `${scope}'s summary`}
				</p>
				{collections && collections.collected > 0 && (
					<p className="text-sm text-muted-foreground">
						collected {scope.toLowerCase()} from{" "}
						{plural(collections.studentPaymentEntries, "payment")}
					</p>
				)}
			</div>
			{collections && (
				<div className="grid grid-cols-3 gap-2">
					{[
						["Collected", collections.collected],
						["Staff paid", collections.salariesPaid],
						["Spent", collections.expensesPaid],
					].map(([label, value]) => (
						<div key={label} className="rounded-lg border p-3">
							<p className="text-xs text-muted-foreground">{label}</p>
							<p className="mt-0.5 text-sm font-semibold tabular-nums">
								{formatNaira(Number(value))}
							</p>
						</div>
					))}
				</div>
			)}
			{collections && (
				<section aria-label="By fee" className="space-y-2">
					<h3 className="text-sm font-medium">By fee</h3>
					{fees.length ? (
						fees.map((fee) => (
							<div key={fee.fee} className="space-y-1">
								<div className="flex justify-between gap-3 text-sm">
									<span className="truncate">{fee.fee}</span>
									<span className="tabular-nums">
										{formatNaira(fee.collected)}
									</span>
								</div>
								<div className="h-1 rounded-full bg-muted">
									<div
										className="h-1 rounded-full bg-primary"
										style={{
											width: `${Math.max(4, Math.round((fee.collected / topFee) * 100))}%`,
										}}
									/>
								</div>
							</div>
						))
					) : (
						<p className="text-sm text-muted-foreground">
							No payments recorded.
						</p>
					)}
				</section>
			)}
			{admissions && (
				<section aria-label="New admissions" className="space-y-1">
					<h3 className="text-sm font-medium">
						New admissions · {admissions.count}
					</h3>
					{admissions.students.length ? (
						<ul className="divide-y text-sm">
							{admissions.students.map((student, index) => (
								<li
									key={`${student.name}-${index}`}
									className="flex justify-between gap-3 py-1.5"
								>
									<span className="truncate">{student.name}</span>
									<span className="shrink-0 text-muted-foreground">
										{student.classroom}
									</span>
								</li>
							))}
						</ul>
					) : (
						<p className="text-sm text-muted-foreground">No new admissions.</p>
					)}
					{admissions.count > admissions.students.length && (
						<p className="text-xs text-muted-foreground">
							and {admissions.count - admissions.students.length} more
						</p>
					)}
					{admissions.returning > 0 && (
						<p className="text-xs text-muted-foreground">
							{plural(admissions.returning, "returning student")} re-enrolled.
						</p>
					)}
				</section>
			)}
			{owing && (
				<section aria-label="Top unpaid balances" className="space-y-1">
					<h3 className="text-sm font-medium">Top unpaid balances</h3>
					<ul className="divide-y text-sm">
						{owing.top.map((student, index) => (
							<li
								key={`${student.name}-${index}`}
								className="flex justify-between gap-3 py-1.5"
							>
								<span className="min-w-0">
									<span className="block truncate">{student.name}</span>
									<span className="block text-xs text-muted-foreground">
										{student.classroom}
									</span>
								</span>
								<span className="shrink-0 tabular-nums">
									{formatNaira(student.outstanding)}
								</span>
							</li>
						))}
					</ul>
					<p className="pt-1 text-sm">
						{formatNaira(owing.totalOutstanding)} outstanding across{" "}
						{plural(owing.studentCount, "student")} · <bdi>{owing.term}</bdi>
					</p>
					<Button asChild size="sm" variant="outline" className="mt-2">
						<a href={owing.href}>See who owes</a>
					</Button>
				</section>
			)}
			{content.notes.map((note) => (
				<p key={note} className="text-xs text-muted-foreground">
					{note}
				</p>
			))}
		</div>
	);
}

function SummaryCard({
	summary,
	email,
	sections,
	onPreview,
}: {
	summary: Outputs["list"]["summaries"][number];
	email: string | null;
	sections: Outputs["list"]["sections"];
	onPreview: (content: SummaryContent) => void;
}) {
	const trpc = useTRPC();
	const list = useQuery(trpc.assistant.summaries.list.queryOptions());
	const [draft, setDraft] = useState(summary);
	useEffect(() => setDraft(summary), [summary]);
	const save = useMutation(
		trpc.assistant.summaries.save.mutationOptions({
			onSuccess: () => list.refetch(),
		}),
	);
	const preview = useMutation(
		trpc.assistant.summaries.preview.mutationOptions({
			onSuccess: (result) => {
				if (result.content) onPreview(result.content);
			},
		}),
	);
	const timeId = useId();
	const copy = kindCopy(summary.kind, sections);
	const noChannel = draft.enabled && !draft.inApp && !draft.email;
	function update(change: Partial<typeof draft>) {
		const next = { ...draft, ...change };
		setDraft(next);
		// The server needs a channel; keep the choice local until one is picked.
		if (next.enabled && !next.inApp && !next.email) return;
		save.mutate({
			kind: next.kind,
			enabled: next.enabled,
			deliveryTime: next.deliveryTime,
			inApp: next.inApp,
			email: next.email,
		});
	}
	const chip = (active: boolean) =>
		`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors disabled:opacity-50 ${
			active
				? "border-primary bg-primary text-primary-foreground"
				: "text-muted-foreground hover:bg-muted"
		}`;
	const Icon = summary.kind === "daily_collections" ? CalendarClock : History;
	return (
		<section
			aria-label={copy.title}
			className={`rounded-xl border p-4 ${draft.enabled ? "" : "bg-muted/30"}`}
		>
			<div className="flex items-start gap-3">
				<span className="mt-0.5 rounded-md border p-1.5 text-muted-foreground">
					<Icon className="size-4" />
				</span>
				<div className="min-w-0 flex-1">
					<h3 className="text-sm font-semibold">{copy.title}</h3>
					<p className="text-xs text-muted-foreground">{copy.description}</p>
				</div>
				<Switch
					aria-label={copy.title}
					checked={draft.enabled}
					onCheckedChange={(enabled) => update({ enabled })}
				/>
			</div>
			{draft.enabled && (
				<div className="mt-4 space-y-3 border-t pt-3">
					<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
						<label htmlFor={timeId} className="w-16 text-muted-foreground">
							Time
						</label>
						<select
							id={timeId}
							aria-label="Delivery time"
							className="rounded-md border bg-background px-2 py-1 text-sm"
							value={draft.deliveryTime}
							onChange={(event) => update({ deliveryTime: event.target.value })}
						>
							{!deliveryTimes.some(
								(time) => time.value === draft.deliveryTime,
							) && (
								<option value={draft.deliveryTime}>{draft.deliveryTime}</option>
							)}
							{deliveryTimes.map((time) => (
								<option key={time.value} value={time.value}>
									{time.label}
								</option>
							))}
						</select>
						<span className="text-xs text-muted-foreground">
							{timeZoneLabel}
						</span>
					</div>
					<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
						<span className="w-16 text-muted-foreground">Send to</span>
						<div className="flex flex-wrap gap-2">
							<button
								type="button"
								aria-pressed={draft.inApp}
								className={chip(draft.inApp)}
								onClick={() => update({ inApp: !draft.inApp })}
							>
								<BellRing className="size-3.5" /> In-app
							</button>
							<button
								type="button"
								aria-pressed={draft.email}
								disabled={!email}
								className={chip(draft.email)}
								onClick={() => update({ email: !draft.email })}
							>
								<Mail className="size-3.5" /> Email
							</button>
						</div>
					</div>
					{draft.email && email && (
						<p className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
							<Mail className="size-3" />
							{email}
						</p>
					)}
					{noChannel && (
						<p role="alert" className="text-xs text-destructive">
							Pick at least one way to receive it.
						</p>
					)}
					{save.error && (
						<p role="alert" className="text-xs text-destructive">
							{save.error.message}
						</p>
					)}
					{summary.kind === "daily_collections" && (
						<div className="flex flex-wrap items-center gap-2 pt-1">
							<Button
								type="button"
								size="sm"
								variant="outline"
								disabled={noChannel || preview.isPending}
								onClick={() =>
									preview.mutate({
										kind: draft.kind,
										inApp: draft.inApp,
										email: draft.email,
									})
								}
							>
								<Send className="mr-1.5 size-3.5" />
								{preview.isPending ? "Sending…" : "Send a preview now"}
							</Button>
							{preview.isSuccess && (
								<output className="flex items-center gap-1 text-xs text-muted-foreground">
									<Check className="size-3.5" />
									Sent to{" "}
									{[draft.inApp && "In-app", draft.email && "Email"]
										.filter(Boolean)
										.join(" and ")}
								</output>
							)}
						</div>
					)}
					{preview.error && (
						<p role="alert" className="text-xs text-destructive">
							{preview.error.message}
						</p>
					)}
					{summary.lastSentAt && (
						<p className="text-xs text-muted-foreground">
							Last sent{" "}
							{new Date(summary.lastSentAt).toLocaleString("en-GB", {
								timeZone: "Africa/Lagos",
								dateStyle: "medium",
								timeStyle: "short",
							})}
						</p>
					)}
				</div>
			)}
		</section>
	);
}

/**
 * Per-user scheduled summaries (ADR-0111): a Summaries button on the
 * Assistant page header, the settings sheet (`?summaries=1`) and the saved
 * summary a notification opens (`?summary=<kind>&period=<key>`).
 */
export function AssistantSummaries() {
	const trpc = useTRPC();
	const router = useRouter();
	const pathname = usePathname();
	const params = useSearchParams();
	const isMobile = useIsMobile();
	const [slot, setSlot] = useState<HTMLElement | null>(null);
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [previewContent, setPreviewContent] = useState<SummaryContent | null>(
		null,
	);
	const linkedKind = params.get("summary");
	const linkedPeriod = params.get("period");
	const linked =
		linkedKind &&
		linkedPeriod &&
		(summaryKinds as readonly string[]).includes(linkedKind)
			? { kind: linkedKind as SummaryKind, period: linkedPeriod }
			: null;
	useEffect(() => {
		setSlot(document.getElementById("headerTitleSlot"));
	}, []);
	useEffect(() => {
		if (params.get("summaries") === "1") setSettingsOpen(true);
	}, [params]);
	const list = useQuery(
		trpc.assistant.summaries.list.queryOptions(undefined, {
			enabled: settingsOpen,
		}),
	);
	const read = useQuery(
		trpc.assistant.summaries.read.queryOptions(
			linked ?? { kind: "daily_collections", period: "-" },
			{ enabled: Boolean(linked), retry: false },
		),
	);
	function clearParams(...keys: string[]) {
		const next = new URLSearchParams(params.toString());
		for (const key of keys) next.delete(key);
		const query = next.toString();
		router.replace(query ? `${pathname}?${query}` : pathname, {
			scroll: false,
		});
	}
	const side = isMobile ? "bottom" : "right";
	const data = list.data;
	const shown = previewContent ?? read.data?.content ?? null;
	return (
		<>
			{slot &&
				createPortal(
					<Button
						type="button"
						size="sm"
						variant="ghost"
						className="h-7 gap-1.5 px-2 text-xs"
						onClick={() => setSettingsOpen(true)}
					>
						<CalendarClock className="size-3.5" />
						Summaries
					</Button>,
					slot,
				)}
			<Sheet
				open={settingsOpen}
				onOpenChange={(open) => {
					setSettingsOpen(open);
					if (!open && params.get("summaries")) clearParams("summaries");
				}}
			>
				<SheetContent
					side={side}
					className={
						isMobile
							? "max-h-[85dvh] overflow-y-auto rounded-t-2xl"
							: "overflow-y-auto sm:max-w-md"
					}
				>
					<SheetHeader>
						<SheetTitle>Summaries</SheetTitle>
						<SheetDescription className="sr-only">
							Choose which Assistant summaries you get, when and how.
						</SheetDescription>
					</SheetHeader>
					<div className="mt-5 space-y-3">
						{list.isPending ? (
							<p className="text-sm text-muted-foreground">Loading…</p>
						) : list.isError ? (
							<p role="alert" className="text-sm">
								{list.error.message}
							</p>
						) : !data?.available ? (
							<p className="rounded-xl border p-4 text-sm text-muted-foreground">
								No scheduled summaries for your role.
							</p>
						) : (
							<>
								<p className="text-xs text-muted-foreground">
									Sent to you only · {timeZoneLabel}
								</p>
								{data.summaries.map((summary) => (
									<SummaryCard
										key={summary.kind}
										summary={summary}
										email={data.email}
										sections={data.sections}
										onPreview={(content) => {
											setSettingsOpen(false);
											setPreviewContent(content);
										}}
									/>
								))}
							</>
						)}
					</div>
				</SheetContent>
			</Sheet>
			<Sheet
				open={Boolean(linked || previewContent)}
				onOpenChange={(open) => {
					if (open) return;
					setPreviewContent(null);
					if (linked) clearParams("summary", "period");
				}}
			>
				<SheetContent
					side={side}
					className={
						isMobile
							? "max-h-[85dvh] overflow-y-auto rounded-t-2xl"
							: "overflow-y-auto sm:max-w-md"
					}
				>
					<SheetHeader>
						<SheetTitle>
							{shown
								? `${shown.kind === "weekly_collections" ? "Weekly" : "Daily"} summary`
								: "Summary"}
						</SheetTitle>
						<SheetDescription>
							{previewContent ? "Preview sent" : "From the School Assistant"}
						</SheetDescription>
					</SheetHeader>
					<div className="mt-5">
						{shown ? (
							<SummaryView content={shown} />
						) : read.isPending && linked ? (
							<p className="text-sm text-muted-foreground">Loading…</p>
						) : (
							<p className="text-sm text-muted-foreground">
								This summary isn't available.
							</p>
						)}
					</div>
				</SheetContent>
			</Sheet>
		</>
	);
}
