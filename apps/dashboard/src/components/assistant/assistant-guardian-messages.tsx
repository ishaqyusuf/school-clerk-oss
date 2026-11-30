"use client";

import { useTRPC, useTRPCClient } from "@/trpc/client";
import {
	type GuardianMessageSkip,
	type GuardianMessagesCard,
	type GuardianMessagesResult,
	guardianSkipLabels,
	parseGuardianMessagesResult,
} from "@school-clerk/ai/contracts";
import { Button } from "@school-clerk/ui/button";
import { cn } from "@school-clerk/ui/cn";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
	AlertTriangle,
	Check,
	ChevronLeft,
	ChevronRight,
	FlaskConical,
	Mail,
	MessageSquare,
	Phone,
	ReceiptText,
} from "lucide-react";
import { useId, useState } from "react";
import { formatNaira } from "./assistant-owing";

const plural = (count: number, one: string, many = `${one}s`) =>
	`${count.toLocaleString()} ${count === 1 ? one : many}`;

const kindTitle = (card: GuardianMessagesCard) =>
	card.kind === "payment_receipt" ? "Payment receipt" : "Fee reminder";

function savedResult(status?: string, result?: unknown) {
	return status === "completed" ? parseGuardianMessagesResult(result) : null;
}

function DryRunBadge() {
	return (
		<span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200">
			<FlaskConical aria-hidden className="size-3" />
			Dry run — emails are logged, not delivered
		</span>
	);
}

function Tally({ result }: { result: GuardianMessagesResult }) {
	const delivered = result.sent + result.dryRun;
	return (
		<p className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
			<span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
				<Check aria-hidden className="size-3.5" />
				{result.dryRun && !result.sent ? "Logged" : "Sent"} {delivered}
			</span>
			{result.failed ? (
				<span className="inline-flex items-center gap-1 font-medium text-destructive">
					<AlertTriangle aria-hidden className="size-3.5" />
					Failed {result.failed}
				</span>
			) : null}
			<span className="text-muted-foreground">Skipped {result.skipped}</span>
		</p>
	);
}

/** Compact transcript card; the batch is reviewed and approved in the review tray. */
export function AssistantGuardianMessagesCard({
	card,
	status,
	result,
	expanded,
	trayId,
	onOpen,
}: {
	card: GuardianMessagesCard;
	status?: string;
	result?: unknown;
	expanded: boolean;
	trayId: string;
	onOpen: (trigger: HTMLButtonElement) => void;
}) {
	const saved = savedResult(status, result);
	const skipped = card.skipped.length;
	const Icon = card.kind === "payment_receipt" ? ReceiptText : Mail;
	return (
		<section className="my-2 grid min-w-0 gap-2.5 rounded-lg border bg-card p-3">
			<div className="flex min-w-0 items-center gap-2">
				<span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
					<Icon aria-hidden className="size-4" />
				</span>
				<div className="min-w-0 flex-1">
					<h3 className="text-sm font-medium">{kindTitle(card)}</h3>
					<p className="text-xs text-muted-foreground">
						{saved
							? `Email · ${saved.dryRun && !saved.sent ? "dry run" : "sent"}`
							: status === "rejected"
								? "Cancelled · nothing was sent"
								: `${plural(card.messages.length, "guardian")} · ${skipped} skipped`}
					</p>
				</div>
			</div>
			{saved ? (
				<Tally result={saved} />
			) : status === "rejected" ? null : (
				<>
					<p className="flex flex-wrap items-center gap-1.5">
						<span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
							<Mail aria-hidden className="size-3" />
							Email
						</span>
						{card.dryRun ? <DryRunBadge /> : null}
					</p>
					{card.messages[0] ? (
						<p className="truncate text-xs" dir="auto">
							<span className="text-muted-foreground">Subject </span>
							{card.messages[0].subject}
						</p>
					) : null}
				</>
			)}
			{status === "rejected" ? null : (
				<Button
					type="button"
					variant="outline"
					size="sm"
					className="min-h-11 justify-self-start"
					aria-expanded={expanded}
					aria-controls={expanded ? trayId : undefined}
					onClick={(event) => onOpen(event.currentTarget)}
				>
					{saved
						? "View statuses"
						: card.messages.length
							? `Review ${plural(card.messages.length, "message")}`
							: "View skipped"}
				</Button>
			)}
		</section>
	);
}

const channelIcons = { email: Mail, sms: Phone, whatsapp: MessageSquare };
const channelNames = { email: "Email", sms: "SMS", whatsapp: "WhatsApp" };

function Channels({ card }: { card: GuardianMessagesCard }) {
	const channels = card.channels.length
		? card.channels
		: [{ channel: card.channel, available: true, reason: null }];
	return (
		<fieldset className="grid gap-1.5">
			<legend className="mb-1 text-xs font-medium text-muted-foreground">
				Channel
			</legend>
			<div className="flex flex-wrap gap-1.5">
				{channels.map((row) => {
					const Icon = channelIcons[row.channel];
					const active = row.channel === card.channel;
					return (
						<span
							key={row.channel}
							aria-disabled={!row.available}
							title={row.reason ?? undefined}
							className={cn(
								"inline-flex min-h-9 items-center gap-1.5 rounded-md border px-2.5 text-xs",
								active && "border-primary bg-primary/5 font-medium",
								!row.available && "border-dashed text-muted-foreground",
							)}
						>
							<Icon aria-hidden className="size-3.5" />
							{channelNames[row.channel]}
							{!row.available ? (
								<span className="text-[11px]">· Not set up</span>
							) : null}
						</span>
					);
				})}
			</div>
			{channels.some((row) => !row.available) ? (
				<p className="text-[11px] text-muted-foreground">
					SMS and WhatsApp need a provider. An admin must connect one first.
				</p>
			) : null}
		</fieldset>
	);
}

function Person({
	name,
	sub,
	trailing,
}: {
	name: string;
	sub: string;
	trailing?: React.ReactNode;
}) {
	return (
		<li className="flex min-w-0 items-center justify-between gap-3 py-2">
			<div className="min-w-0">
				<bdi className="block truncate text-sm" dir="auto">
					{name}
				</bdi>
				<span
					className="block truncate text-xs text-muted-foreground"
					dir="auto"
				>
					{sub}
				</span>
			</div>
			{trailing}
		</li>
	);
}

function SkippedGroups({ skipped }: { skipped: GuardianMessageSkip[] }) {
	const groups = new Map<
		GuardianMessageSkip["reason"],
		GuardianMessageSkip[]
	>();
	for (const row of skipped)
		groups.set(row.reason, [...(groups.get(row.reason) ?? []), row]);
	return (
		<>
			{[...groups].map(([reason, rows]) => (
				<section
					key={reason}
					aria-label={`Skipped, ${guardianSkipLabels[reason]}`}
				>
					<h4 className="flex items-center justify-between border-b pb-1 pt-3 text-xs font-medium text-muted-foreground">
						<span>Skipped — {guardianSkipLabels[reason].toLowerCase()}</span>
						<span className="tabular-nums">{rows.length}</span>
					</h4>
					<ul className="divide-y">
						{rows.map((row) => (
							<Person
								key={`${row.guardianId}:${row.studentId}`}
								name={row.guardianName ?? row.studentName}
								sub={
									row.guardianName
										? `For ${row.studentName}`
										: "No guardian linked"
								}
							/>
						))}
					</ul>
				</section>
			))}
		</>
	);
}

/** Tabbed review in the tray: message preview, recipients, then one approval for the batch. */
export function AssistantGuardianMessagesReview({
	card,
	draftId,
	status,
	result,
	expiresAt,
	busy,
}: {
	card: GuardianMessagesCard;
	draftId?: string;
	status?: string;
	result?: unknown;
	expiresAt?: string;
	busy: boolean;
}) {
	const trpc = useTRPC();
	const client = useQueryClient();
	const tabsId = useId();
	const [tab, setTab] = useState<"preview" | "recipients">("preview");
	const [index, setIndex] = useState(0);
	const [error, setError] = useState("");
	const refresh = () =>
		client.invalidateQueries({ queryKey: trpc.assistant.proposals.queryKey() });
	const send = useMutation(
		trpc.assistant.sendGuardianMessages.mutationOptions({
			retry: false,
			onSuccess: () => {
				setTab("recipients");
				return refresh();
			},
			onError: (failure) => setError(failure.message),
		}),
	);
	const api = useTRPCClient();
	const cancel = useMutation({
		mutationFn: (proposalId: string) =>
			api.assistant.decide.mutate({
				proposalId,
				approve: false,
				requestId: crypto.randomUUID(),
			}),
		retry: false,
		onSuccess: refresh,
		onError: (failure) => setError(failure.message),
	});
	const saved =
		parseGuardianMessagesResult(send.data) ?? savedResult(status, result);
	const expired =
		!saved &&
		(status === "rejected" ||
			(expiresAt ? new Date(expiresAt) <= new Date() : false));
	const message = card.messages[Math.min(index, card.messages.length - 1)];
	const count = card.messages.length;
	const pending = send.isPending || cancel.isPending;

	return (
		<div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
			<p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
				<span>
					{plural(count, "guardian")} · {card.skipped.length} skipped
					{card.term ? ` · ${card.term}` : ""}
				</span>
				{card.dryRun ? <DryRunBadge /> : null}
			</p>
			{saved ? <Tally result={saved} /> : null}
			<div
				role="tablist"
				aria-label="Review sections"
				className="flex gap-1 border-b"
			>
				{(
					[
						["preview", "Message preview", null],
						["recipients", "Recipients", count + card.skipped.length],
					] as const
				).map(([id, label, n]) => (
					<button
						key={id}
						type="button"
						role="tab"
						id={`${tabsId}-${id}`}
						aria-selected={tab === id}
						aria-controls={`${tabsId}-${id}-panel`}
						tabIndex={tab === id ? 0 : -1}
						onClick={() => setTab(id)}
						onKeyDown={(event) => {
							if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
								const next = id === "preview" ? "recipients" : "preview";
								setTab(next);
								document.getElementById(`${tabsId}-${next}`)?.focus();
							}
						}}
						className={cn(
							"-mb-px min-h-10 border-b-2 border-transparent px-3 text-sm text-muted-foreground",
							tab === id && "border-primary font-medium text-foreground",
						)}
					>
						{label}
						{n ? <span className="ms-1 text-xs tabular-nums">{n}</span> : null}
					</button>
				))}
			</div>
			{tab === "preview" ? (
				<div
					role="tabpanel"
					id={`${tabsId}-preview-panel`}
					aria-labelledby={`${tabsId}-preview`}
					className="grid gap-3"
				>
					<Channels card={card} />
					{message ? (
						<>
							<div className="flex items-center gap-2 text-xs">
								<span className="text-muted-foreground">Preview for</span>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									className="size-8"
									aria-label="Previous guardian"
									disabled={index === 0}
									onClick={() => setIndex((value) => Math.max(0, value - 1))}
								>
									<ChevronLeft className="size-4" />
								</Button>
								<bdi className="min-w-0 flex-1 truncate font-medium" dir="auto">
									{message.guardianName}
								</bdi>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									className="size-8"
									aria-label="Next guardian"
									disabled={index >= count - 1}
									onClick={() =>
										setIndex((value) => Math.min(count - 1, value + 1))
									}
								>
									<ChevronRight className="size-4" />
								</Button>
								<span className="tabular-nums text-muted-foreground">
									{index + 1} of {count}
								</span>
							</div>
							<article
								className="grid gap-2 rounded-md border bg-muted/30 p-3 text-sm"
								aria-live="polite"
							>
								<dl className="grid gap-1 text-xs">
									<div className="flex gap-2">
										<dt className="w-14 shrink-0 text-muted-foreground">To</dt>
										<dd className="min-w-0 truncate" dir="auto">
											{message.guardianName} · {message.address}
										</dd>
									</div>
									<div className="flex gap-2">
										<dt className="w-14 shrink-0 text-muted-foreground">
											Subject
										</dt>
										<dd className="min-w-0 font-medium" dir="auto">
											{message.subject}
										</dd>
									</div>
								</dl>
								<p className="whitespace-pre-line border-t pt-2" dir="auto">
									{message.body}
								</p>
							</article>
						</>
					) : (
						<p className="text-sm text-muted-foreground">
							No guardian in this batch has an email on file.
						</p>
					)}
				</div>
			) : (
				<div
					role="tabpanel"
					id={`${tabsId}-recipients-panel`}
					aria-labelledby={`${tabsId}-recipients`}
				>
					{saved ? (
						<ul className="divide-y" aria-label="Delivery status">
							{saved.deliveries.map((row) => (
								<Person
									key={row.key}
									name={row.guardianName ?? row.studentName}
									sub={
										!row.guardianName
											? "Student"
											: row.status === "failed" && row.reason
												? `For ${row.studentName} · ${row.reason}`
												: `For ${row.studentName}`
									}
									trailing={
										<span
											className={cn(
												"shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium",
												row.status === "sent" || row.status === "dry_run"
													? "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
													: row.status === "failed"
														? "bg-destructive/10 text-destructive"
														: "bg-muted text-muted-foreground",
											)}
										>
											{row.status === "sent"
												? "Sent"
												: row.status === "dry_run"
													? "Logged"
													: row.status === "failed"
														? "Failed"
														: `Skipped · ${row.reason ?? ""}`}
										</span>
									}
								/>
							))}
						</ul>
					) : (
						<>
							<h4 className="flex items-center justify-between border-b pb-1 text-xs font-medium">
								<span>Will send</span>
								<span className="tabular-nums">{count}</span>
							</h4>
							<ul className="divide-y">
								{card.messages.map((row) => (
									<Person
										key={row.key}
										name={row.guardianName}
										sub={`${row.relation ? `${row.relation} of ` : "For "}${row.studentName}${row.classroom ? ` · ${row.classroom}` : ""} · ${row.address}`}
										trailing={
											<span className="shrink-0 text-xs tabular-nums">
												{formatNaira(row.amount)}
											</span>
										}
									/>
								))}
							</ul>
							<SkippedGroups skipped={card.skipped} />
							{card.unresolved.length ? (
								<p className="pt-3 text-xs text-muted-foreground">
									Not included: {card.unresolved.join(", ")}
								</p>
							) : null}
							{card.truncated ? (
								<p className="pt-2 text-xs text-muted-foreground">
									Only the largest balances are included. Narrow the class or
									fee to reach the rest.
								</p>
							) : null}
						</>
					)}
				</div>
			)}
			{error ? (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			) : null}
			{saved || expired ? (
				expired ? (
					<p className="text-sm text-muted-foreground">
						{status === "rejected"
							? "Cancelled · nothing was sent."
							: "This draft expired. Ask the Assistant to prepare it again."}
					</p>
				) : null
			) : (
				<div className="sticky -bottom-3 -mx-3 -mb-3 sm:-bottom-4 sm:-mb-4 flex flex-wrap items-center justify-between gap-2 border-t bg-background px-3 py-2 sm:-mx-4 sm:px-4">
					<span className="text-xs text-muted-foreground">
						{card.skipped.length} skipped
					</span>
					<div className="flex gap-2">
						<Button
							type="button"
							variant="outline"
							className="min-h-11"
							disabled={busy || pending || !draftId}
							onClick={() => draftId && cancel.mutate(draftId)}
						>
							Cancel
						</Button>
						<Button
							type="button"
							className="min-h-11"
							disabled={busy || pending || !draftId || !count}
							onClick={() => {
								setError("");
								if (draftId) send.mutate({ draftId, exclude: [] });
							}}
						>
							{send.isPending
								? "Sending…"
								: `Send to ${plural(count, "guardian")}`}
						</Button>
					</div>
				</div>
			)}
		</div>
	);
}
