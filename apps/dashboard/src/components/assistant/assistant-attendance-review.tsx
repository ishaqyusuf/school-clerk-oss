"use client";

import { useTRPC } from "@/trpc/client";
import {
	type AttendanceDraftCard,
	type AttendanceDraftStatus,
	attendanceDifferences,
	attendanceDraftStatuses,
	countAttendanceStatuses,
	initialAttendanceStatuses,
} from "@school-clerk/ai/contracts";
import { Button } from "@school-clerk/ui/button";
import { cn } from "@school-clerk/ui/cn";
import { Input } from "@school-clerk/ui/input";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ClipboardCheck } from "lucide-react";
import { useId, useMemo, useState } from "react";

const statusLabels: Record<string, string> = {
	PRESENT: "Present",
	ABSENT: "Absent",
	LATE: "Late",
	EXCUSED: "Excused",
	LEAVE: "Leave",
};
const statusTone: Record<AttendanceDraftStatus, string> = {
	PRESENT: "aria-pressed:bg-emerald-600 aria-pressed:text-white",
	ABSENT: "aria-pressed:bg-destructive aria-pressed:text-white",
	LATE: "aria-pressed:bg-amber-500 aria-pressed:text-white",
};

function dayLabel(date: string) {
	return new Intl.DateTimeFormat("en-NG", {
		weekday: "short",
		day: "numeric",
		month: "short",
		year: "numeric",
		timeZone: "UTC",
	}).format(new Date(`${date}T00:00:00.000Z`));
}

function countsLabel(counts: Record<AttendanceDraftStatus, number>) {
	return `${counts.PRESENT} present · ${counts.ABSENT} absent · ${counts.LATE} late`;
}

type SavedAttendance = {
	attendanceId?: string;
	counts?: Record<AttendanceDraftStatus, number>;
	replaced?: boolean;
};
function savedAttendance(value: unknown): SavedAttendance | null {
	return value && typeof value === "object" ? (value as SavedAttendance) : null;
}

/** Compact transcript card; the review itself opens in the review tray. */
export function AssistantAttendanceCard({
	card,
	status,
	result,
	expanded,
	trayId,
	onOpen,
}: {
	card: AttendanceDraftCard;
	status?: string;
	result?: unknown;
	expanded: boolean;
	trayId: string;
	onOpen: (trigger: HTMLButtonElement) => void;
}) {
	const recorded = status === "completed";
	const counts =
		(recorded && savedAttendance(result)?.counts) ||
		countAttendanceStatuses(initialAttendanceStatuses(card).values());
	const needsChoice = card.exceptions.some((row) => row.matches.length !== 1);
	return (
		<section className="my-2 flex min-w-0 flex-wrap items-center gap-2 rounded-lg border bg-card p-3">
			<span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
				<ClipboardCheck aria-hidden className="size-4" />
			</span>
			<div className="min-w-0 flex-1">
				<h3 className="text-sm font-medium">
					{recorded ? "Attendance saved" : "Record attendance"}
				</h3>
				<p className="break-words text-xs text-muted-foreground" dir="auto">
					{card.classroom.name} · {dayLabel(card.date)}
				</p>
				<p className="text-xs text-muted-foreground">{countsLabel(counts)}</p>
				{!recorded && (needsChoice || card.existing) ? (
					<p className="mt-1 flex flex-wrap gap-1">
						{needsChoice ? (
							<span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200">
								Choose a student
							</span>
						) : null}
						{card.existing ? (
							<span className="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-medium text-sky-900 dark:bg-sky-950 dark:text-sky-200">
								Already recorded
							</span>
						) : null}
					</p>
				) : null}
			</div>
			<Button
				type="button"
				variant="outline"
				size="sm"
				className="min-h-11"
				aria-expanded={expanded}
				aria-controls={expanded ? trayId : undefined}
				onClick={(event) => onOpen(event.currentTarget)}
			>
				{recorded ? "View record" : "Open review"}
			</Button>
		</section>
	);
}

function StatusControl({
	label,
	value,
	onChange,
}: {
	label: string;
	value: AttendanceDraftStatus;
	onChange: (value: AttendanceDraftStatus) => void;
}) {
	return (
		<fieldset className="flex shrink-0 overflow-hidden rounded-md border">
			<legend className="sr-only">{label}</legend>
			{attendanceDraftStatuses.map((status) => (
				<button
					key={status}
					type="button"
					aria-pressed={value === status}
					onClick={() => onChange(status)}
					className={cn(
						"min-h-9 min-w-9 border-s px-2 text-xs font-medium first:border-s-0 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring",
						statusTone[status],
					)}
				>
					<span aria-hidden>{statusLabels[status]?.[0]}</span>
					<span className="sr-only">{statusLabels[status]}</span>
				</button>
			))}
		</fieldset>
	);
}

function StudentRow({
	name,
	status,
	comment,
	onStatus,
	onComment,
}: {
	name: string;
	status: AttendanceDraftStatus;
	comment?: string;
	onStatus: (value: AttendanceDraftStatus) => void;
	onComment?: (value: string) => void;
}) {
	return (
		<li className="grid gap-1.5 py-2">
			<div className="flex min-w-0 items-center gap-2">
				<span className="min-w-0 flex-1 truncate text-sm" dir="auto">
					{name}
				</span>
				<StatusControl
					label={`${name} attendance`}
					value={status}
					onChange={onStatus}
				/>
			</div>
			{onComment && status !== "PRESENT" ? (
				<Input
					value={comment ?? ""}
					maxLength={200}
					placeholder="Remark (optional)"
					aria-label={`Remark for ${name}`}
					className="h-9 text-sm"
					onChange={(event) => onComment(event.target.value)}
				/>
			) : null}
		</li>
	);
}

/** Tray review: exceptions and choices first, recorded differences, then the whole roster. */
export function AssistantAttendanceReview({
	card,
	draftId,
	status,
	result,
	expiresAt,
	busy,
}: {
	card: AttendanceDraftCard;
	draftId?: string;
	status?: string;
	result?: unknown;
	expiresAt?: string;
	busy: boolean;
}) {
	const trpc = useTRPC();
	const client = useQueryClient();
	const replaceId = useId();
	const [statuses, setStatuses] = useState(() =>
		initialAttendanceStatuses(card),
	);
	const [comments, setComments] = useState(
		() =>
			new Map(
				card.exceptions.flatMap((row) =>
					row.note && row.matches.length === 1 && row.matches[0]
						? [[row.matches[0].id, row.note] as const]
						: [],
				),
			),
	);
	/** Operator choices for names that matched several students or none; null means skipped. */
	const [choices, setChoices] = useState(new Map<number, string | null>());
	const [showRoster, setShowRoster] = useState(false);
	const [replace, setReplace] = useState(false);
	const [error, setError] = useState("");
	const mutation = useMutation(
		trpc.assistant.completeAttendanceDraft.mutationOptions({
			retry: false,
			onSuccess: () =>
				client.invalidateQueries({
					queryKey: trpc.assistant.proposals.queryKey(),
				}),
			onError: (failure) => setError(failure.message),
		}),
	);
	const names = useMemo(
		() => new Map(card.roster.map((student) => [student.id, student.name])),
		[card.roster],
	);
	const saved =
		savedAttendance(mutation.data) ??
		(status === "completed" ? savedAttendance(result) : null);
	const expired =
		status !== "completed" &&
		(status === "expired" ||
			status === "declined" ||
			(expiresAt ? new Date(expiresAt) <= new Date() : false));

	if (saved)
		return (
			<output className="grid gap-2 text-sm">
				<p className="font-medium">
					{saved.replaced ? "Attendance updated" : "Attendance recorded"} for{" "}
					{card.classroom.name} · {dayLabel(card.date)}
				</p>
				{saved.counts ? (
					<p className="text-muted-foreground">{countsLabel(saved.counts)}</p>
				) : null}
			</output>
		);

	const setStatus = (id: string, value: AttendanceDraftStatus) =>
		setStatuses((current) => new Map(current).set(id, value));
	const setComment = (id: string, value: string) =>
		setComments((current) => new Map(current).set(id, value));
	const unresolved = card.exceptions.flatMap((row, index) =>
		row.matches.length === 1 || choices.has(index) ? [] : [index],
	);
	const exceptionIds = new Set(
		[...statuses].flatMap(([id, value]) => (value === "PRESENT" ? [] : [id])),
	);
	const differences = attendanceDifferences(card, statuses);
	const counts = countAttendanceStatuses(statuses.values());

	function choose(index: number, id: string | null) {
		const previous = choices.get(index);
		const exception = card.exceptions[index];
		if (!exception) return;
		setChoices((current) => new Map(current).set(index, id));
		setStatuses((current) => {
			const next = new Map(current);
			if (previous) next.set(previous, "PRESENT");
			if (id) next.set(id, exception.status);
			return next;
		});
		if (id && exception.note) setComment(id, exception.note);
	}

	function save() {
		if (!draftId || busy || mutation.isPending) return;
		if (unresolved.length) {
			setError("Choose who each highlighted name means, or skip it.");
			return;
		}
		if (card.existing && !replace) {
			setError("Confirm that this replaces the attendance already recorded.");
			return;
		}
		setError("");
		mutation.mutate({
			draftId,
			statuses: card.roster.map((student) => {
				const value = statuses.get(student.id) ?? "PRESENT";
				const comment = comments.get(student.id)?.trim();
				return {
					id: student.id,
					status: value,
					...(value !== "PRESENT" && comment ? { comment } : {}),
				};
			}),
			...(card.existing
				? {
						replace: {
							attendanceId: card.existing.id,
							revision: card.existing.revision,
						},
					}
				: {}),
		});
	}

	return (
		<fieldset
			disabled={busy || mutation.isPending || expired}
			className="grid min-w-0 gap-4"
		>
			<legend className="sr-only">Attendance review</legend>
			<p className="text-sm">
				<span className="font-medium" dir="auto">
					{card.classroom.name}
				</span>{" "}
				· {dayLabel(card.date)}
			</p>

			{card.exceptions.some((row) => row.matches.length !== 1) ? (
				<section className="grid gap-2" aria-label="Names to confirm">
					<h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
						Confirm names
					</h4>
					{card.exceptions.map((row, index) => {
						if (row.matches.length === 1) return null;
						const chosen = choices.get(index);
						return (
							<div
								// biome-ignore lint/suspicious/noArrayIndexKey: exceptions are an immutable draft list.
								key={index}
								className={cn(
									"grid gap-2 rounded-lg border p-3",
									!choices.has(index) &&
										"border-amber-400 bg-amber-50/60 dark:bg-amber-950/30",
								)}
							>
								<p className="text-sm" dir="auto">
									{row.matches.length
										? `Which ${row.name} was ${statusLabels[row.status]?.toLowerCase()}?`
										: `No student named ${row.name} is in this class.`}
								</p>
								<div className="flex gap-2 overflow-x-auto pb-1">
									{row.matches.map((match) => (
										<Button
											key={match.id}
											type="button"
											size="sm"
											variant={chosen === match.id ? "default" : "outline"}
											aria-pressed={chosen === match.id}
											className="min-h-11 shrink-0"
											onClick={() => choose(index, match.id)}
										>
											<span dir="auto">{match.name}</span>
										</Button>
									))}
									<Button
										type="button"
										size="sm"
										variant={chosen === null ? "secondary" : "ghost"}
										aria-pressed={chosen === null}
										className="min-h-11 shrink-0"
										onClick={() => choose(index, null)}
									>
										{row.matches.length ? "None of them" : "Skip"}
									</Button>
								</div>
								{!row.matches.length ? (
									<label className="grid gap-1 text-xs text-muted-foreground">
										Or pick from the roster
										<select
											className="h-11 rounded-md border bg-background px-2 text-sm text-foreground"
											value={chosen ?? ""}
											onChange={(event) =>
												choose(index, event.target.value || null)
											}
										>
											<option value="">Choose a student</option>
											{card.roster.map((student) => (
												<option key={student.id} value={student.id}>
													{student.name}
												</option>
											))}
										</select>
									</label>
								) : null}
							</div>
						);
					})}
				</section>
			) : null}

			{card.existing ? (
				<section
					className="grid gap-2 rounded-lg border border-sky-300 bg-sky-50/60 p-3 dark:border-sky-800 dark:bg-sky-950/30"
					aria-label="Changes from recorded attendance"
				>
					<h4 className="text-sm font-medium">
						Changes from recorded attendance
					</h4>
					{differences.length ? (
						<ul className="grid gap-1 text-sm">
							{differences.map((row) => (
								<li key={row.id} className="flex flex-wrap gap-x-2">
									<span className="font-medium" dir="auto">
										{row.name}
									</span>
									<span className="text-muted-foreground">
										{row.before ? statusLabels[row.before] : "Not marked"} →{" "}
										{statusLabels[row.after]}
									</span>
								</li>
							))}
						</ul>
					) : (
						<p className="text-sm text-muted-foreground">
							This review matches the recorded attendance.
						</p>
					)}
					<label
						htmlFor={replaceId}
						className="flex min-h-11 items-center gap-2 text-sm"
					>
						<input
							id={replaceId}
							type="checkbox"
							className="size-4"
							checked={replace}
							onChange={(event) => setReplace(event.target.checked)}
						/>
						Replace the recorded attendance
					</label>
				</section>
			) : null}

			<section className="grid gap-1" aria-label="Not present">
				<h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
					Not present
				</h4>
				{exceptionIds.size ? (
					<ul className="divide-y">
						{[...exceptionIds].map((id) => (
							<StudentRow
								key={id}
								name={names.get(id) ?? "Student"}
								status={statuses.get(id) ?? "PRESENT"}
								comment={comments.get(id)}
								onStatus={(value) => setStatus(id, value)}
								onComment={(value) => setComment(id, value)}
							/>
						))}
					</ul>
				) : (
					<p className="text-sm text-muted-foreground">
						Everyone is marked present.
					</p>
				)}
			</section>

			<section className="grid gap-1">
				<Button
					type="button"
					variant="ghost"
					className="min-h-11 justify-between px-0"
					aria-expanded={showRoster}
					onClick={() => setShowRoster((value) => !value)}
				>
					All {card.roster.length} students
					<ChevronDown
						aria-hidden
						className={cn(
							"size-4 transition-transform",
							showRoster && "rotate-180",
						)}
					/>
				</Button>
				{showRoster ? (
					<ul className="divide-y">
						{card.roster.map((student) => (
							<StudentRow
								key={student.id}
								name={student.name}
								status={statuses.get(student.id) ?? "PRESENT"}
								onStatus={(value) => setStatus(student.id, value)}
							/>
						))}
					</ul>
				) : null}
			</section>

			<div className="sticky bottom-0 -mx-3 grid gap-2 border-t bg-card px-3 pt-3 sm:-mx-4 sm:px-4">
				<p className="text-xs text-muted-foreground" aria-live="polite">
					{countsLabel(counts)}
					{unresolved.length ? ` · ${unresolved.length} to confirm` : ""}
				</p>
				{error ? (
					<p className="text-sm text-destructive" role="alert">
						{error}
					</p>
				) : null}
				{expired ? (
					<p className="text-sm text-muted-foreground">
						This draft expired. Ask the Assistant again to start a new review.
					</p>
				) : null}
				<Button
					type="button"
					className="min-h-11"
					disabled={
						!draftId ||
						Boolean(unresolved.length) ||
						(Boolean(card.existing) && !replace)
					}
					onClick={save}
				>
					{mutation.isPending
						? "Saving…"
						: card.existing
							? "Replace attendance"
							: "Save attendance"}
				</Button>
			</div>
		</fieldset>
	);
}
