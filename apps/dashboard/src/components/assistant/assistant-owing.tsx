"use client";
import type { OutstandingFeesResult } from "@school-clerk/ai/contracts";
import { Button } from "@school-clerk/ui/button";
import { Users } from "lucide-react";

const currency = new Intl.NumberFormat("en-NG", {
	style: "currency",
	currency: "NGN",
	maximumFractionDigits: 2,
	minimumFractionDigits: 0,
});
export const formatNaira = (value: number) => currency.format(value);

export type OwingStudent = OutstandingFeesResult["students"][number];

function filterChips(data: OutstandingFeesResult) {
	return [
		data.term,
		...data.filters.classrooms.slice(0, 3),
		data.filters.classrooms.length > 3
			? `+${data.filters.classrooms.length - 3} classes`
			: null,
		data.filters.fee,
		data.filters.feeType
			? data.filters.feeType.replace("_FEE", "").toLowerCase()
			: null,
	].filter((chip): chip is string => Boolean(chip));
}

const plural = (count: number, one: string, many = `${one}s`) =>
	`${count.toLocaleString()} ${count === 1 ? one : many}`;

/** Compact transcript card. The full list opens in the review tray. */
export function AssistantOwingCard({
	data,
	expanded,
	trayId,
	onOpen,
}: {
	data: OutstandingFeesResult;
	expanded: boolean;
	trayId: string;
	onOpen: (trigger: HTMLButtonElement) => void;
}) {
	const empty = data.studentCount === 0;
	return (
		<section className="my-2 grid min-w-0 gap-3 rounded-lg border bg-card p-3">
			<div className="flex min-w-0 flex-wrap items-center gap-2">
				<span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
					<Users aria-hidden className="size-4" />
				</span>
				<div className="min-w-0 flex-1">
					<h3 className="text-sm font-medium">Who owes</h3>
					<p className="text-xs text-muted-foreground">
						{empty
							? "No outstanding balances"
							: [
									plural(data.studentCount, "student"),
									plural(data.classCount, "class", "classes"),
								].join(" · ")}
					</p>
				</div>
				<p className="text-base font-semibold tabular-nums">
					{formatNaira(data.totalOutstanding)}
				</p>
			</div>
			<ul className="flex flex-wrap gap-1.5" aria-label="Filters">
				{filterChips(data).map((chip) => (
					<li
						key={chip}
						dir="auto"
						className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"
					>
						{chip}
					</li>
				))}
			</ul>
			{!empty && (
				<>
					<ul className="grid gap-1 text-sm">
						{data.classes.slice(0, 3).map((row) => (
							<li
								key={row.classroomId ?? "none"}
								className="flex min-w-0 items-center justify-between gap-3"
							>
								<span className="truncate">
									<bdi>{row.name}</bdi>
									<span className="ms-1 text-xs text-muted-foreground">
										· {row.studentCount}
									</span>
								</span>
								<span className="shrink-0 tabular-nums">
									{formatNaira(row.outstanding)}
								</span>
							</li>
						))}
						{data.classes.length > 3 && (
							<li className="text-xs text-muted-foreground">
								+{plural(data.classes.length - 3, "more class", "more classes")}
							</li>
						)}
					</ul>
					<Button
						type="button"
						variant="outline"
						size="sm"
						className="min-h-11 justify-self-start"
						aria-expanded={expanded}
						aria-controls={expanded ? trayId : undefined}
						onClick={(event) => onOpen(event.currentTarget)}
					>
						Open list
					</Button>
				</>
			)}
		</section>
	);
}

/** Class-grouped list shown in the review tray. Rows can start a payment draft. */
export function AssistantOwingList({
	data,
	busy,
	onReceive,
}: {
	data: OutstandingFeesResult;
	busy: boolean;
	onReceive: (student: OwingStudent) => void;
}) {
	const groups = data.classes
		.map((row) => ({
			...row,
			students: data.students.filter(
				(student) => student.classroomId === row.classroomId,
			),
		}))
		.filter((row) => row.students.length > 0);
	const listedClasses = new Set(data.classes.map((row) => row.classroomId));
	const unlisted = data.students.filter(
		(student) => !listedClasses.has(student.classroomId),
	);
	if (unlisted.length)
		groups.push({
			classroomId: null,
			name: "Other classes",
			outstanding: unlisted.reduce((sum, row) => sum + row.outstanding, 0),
			studentCount: unlisted.length,
			students: unlisted,
		});
	const shown = data.students.length;
	return (
		<div className="grid min-w-0 gap-3">
			<div className="flex items-baseline justify-between gap-3 text-sm">
				<span className="text-muted-foreground" dir="auto">
					{data.term}
				</span>
				<span className="font-semibold tabular-nums">
					{formatNaira(data.totalOutstanding)}
				</span>
			</div>
			{groups.map((group) => (
				<section
					key={`${group.classroomId ?? "none"}:${group.name}`}
					className="min-w-0"
				>
					<h4 className="sticky top-0 z-[1] flex items-baseline justify-between gap-3 border-b bg-card py-2 text-xs font-medium">
						<span className="truncate">
							<bdi>{group.name}</bdi>
							<span className="ms-1 text-muted-foreground">
								·{" "}
								{group.students.length < group.studentCount
									? `${group.students.length} of ${group.studentCount}`
									: group.studentCount}
							</span>
						</span>
						<span className="shrink-0 tabular-nums">
							{formatNaira(group.outstanding)}
						</span>
					</h4>
					<ul className="divide-y">
						{group.students.map((student) => (
							<li
								key={`${student.studentId}:${student.classroomId ?? ""}`}
								className="flex min-w-0 items-center gap-3 py-2"
							>
								<div className="min-w-0 flex-1">
									<p dir="auto" className="truncate text-sm">
										{student.name}
									</p>
									<p
										dir="auto"
										className="truncate text-xs text-muted-foreground"
									>
										{student.fees.join(", ")}
									</p>
								</div>
								<span className="shrink-0 text-sm tabular-nums">
									{formatNaira(student.outstanding)}
								</span>
								<Button
									type="button"
									variant="outline"
									size="sm"
									className="min-h-11 shrink-0"
									disabled={busy}
									aria-label={`Receive payment from ${student.name}`}
									onClick={() => onReceive(student)}
								>
									Receive
								</Button>
							</li>
						))}
					</ul>
				</section>
			))}
			{data.truncated && (
				<p className="text-xs text-muted-foreground">
					Showing the {shown} largest balances of {data.studentCount} students.{" "}
					<a href={data.href} className="underline">
						Open the owing page
					</a>{" "}
					for the rest.
				</p>
			)}
		</div>
	);
}

/** Composer text for a row's payment draft. The model resolves it with the existing draft tool. */
export function owingPaymentPrompt(student: OwingStudent) {
	const fee = student.fees.length === 1 ? student.fees[0] : undefined;
	return `Receive payment from ${student.name} (${student.classroom})${
		fee ? ` for ${fee}` : ""
	}. Outstanding: ${formatNaira(student.outstanding)}. Amount received: `;
}
