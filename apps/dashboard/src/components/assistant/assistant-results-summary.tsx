"use client";
import {
	type MissingScores,
	type RankedStudent,
	type ReportCardsResult,
	type ResultsScopeDenied,
	type ResultsSummaryResult,
	resultsBands,
} from "@school-clerk/ai/contracts";
import { Button } from "@school-clerk/ui/button";
import { cn } from "@school-clerk/ui/cn";
import {
	AlertTriangle,
	BarChart3,
	Lock,
	Printer,
	TrendingDown,
	TrendingUp,
} from "lucide-react";
import type { ReactNode } from "react";
import { fillComposer } from "./assistant-role-guide";

const plural = (count: number, one: string, many = `${one}s`) =>
	`${count.toLocaleString()} ${count === 1 ? one : many}`;
const pct = (value: number | null | undefined) =>
	value == null
		? "–"
		: `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;

const linkButton =
	"inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md border bg-background px-3 text-sm font-medium shadow-xs hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const warnButton =
	"border-amber-300 bg-amber-100 text-amber-950 hover:bg-amber-200 dark:border-amber-800 dark:bg-amber-900 dark:text-amber-50 dark:hover:bg-amber-800";
const primaryLink =
	"border-primary bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground";

function resultsTitle(data: ResultsSummaryResult) {
	return (
		data.subject ??
		(data.subjectsCovered === "assigned" ? "Your subjects" : "Overall")
	);
}

function CardHead({
	icon,
	title,
	sub,
	aside,
}: {
	icon: ReactNode;
	title: ReactNode;
	sub: ReactNode;
	aside?: ReactNode;
}) {
	return (
		<div className="flex min-w-0 items-center gap-2">
			<span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
				{icon}
			</span>
			<div className="min-w-0 flex-1">
				<h3 className="truncate text-sm font-medium">{title}</h3>
				<p className="truncate text-xs text-muted-foreground">{sub}</p>
			</div>
			{aside}
		</div>
	);
}

function Chips({ items }: { items: string[] }) {
	return (
		<ul className="flex flex-wrap gap-1.5" aria-label="Filters">
			{items.map((chip) => (
				<li
					key={chip}
					className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"
				>
					<bdi>{chip}</bdi>
				</li>
			))}
		</ul>
	);
}

/** Report-card bands as bars, with a marker at the class average. */
function Distribution({ data }: { data: ResultsSummaryResult }) {
	const peak = Math.max(1, ...data.distribution.map((band) => band.count));
	const average = data.average ?? 0;
	const index = Math.max(
		0,
		resultsBands.findIndex(
			(band) =>
				Math.floor(average) >= band.min && Math.floor(average) <= band.max,
		),
	);
	const band = resultsBands[index] ?? resultsBands[0];
	const within = Math.min(
		1,
		Math.max(0, (average - band.min) / (band.max + 1 - band.min)),
	);
	const left = ((index + within) / resultsBands.length) * 100;
	const label = `Score distribution: ${data.distribution
		.map((row) => `${row.label}%: ${row.count}`)
		.join(", ")}. Average ${pct(data.average)}.`;
	return (
		<figure role="img" aria-label={label} className="grid gap-1" dir="ltr">
			<div className="relative grid h-24 grid-cols-6 items-end gap-1 pt-5">
				{data.distribution.map((row, i) => (
					<div key={row.label} className="flex h-full flex-col justify-end">
						<span className="text-center text-[11px] tabular-nums text-muted-foreground">
							{row.count || ""}
						</span>
						<span
							className={cn(
								"block rounded-sm",
								!row.count
									? "bg-muted"
									: i === 0
										? "bg-amber-500/70"
										: "bg-primary/70",
							)}
							style={{
								height: `calc((100% - 18px) * ${row.count ? Math.max(0.06, row.count / peak) : 0.04})`,
							}}
						/>
					</div>
				))}
				{data.average != null ? (
					<span
						aria-hidden
						className="pointer-events-none absolute inset-y-0 border-l-2 border-dashed border-foreground/60"
						style={{ left: `${left}%` }}
					>
						<span className="absolute -top-0.5 left-1 whitespace-nowrap rounded bg-foreground px-1 text-[10px] font-medium text-background">
							Avg {pct(data.average)}
						</span>
					</span>
				) : null}
			</div>
			<div
				aria-hidden
				className="grid grid-cols-6 gap-1 text-center text-[10px] tabular-nums text-muted-foreground"
			>
				{data.distribution.map((row) => (
					<span key={row.label}>{row.label}</span>
				))}
			</div>
		</figure>
	);
}

function HighLow({ data }: { data: ResultsSummaryResult }) {
	const chip = (student: RankedStudent | null, up: boolean) =>
		student ? (
			<span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs">
				{up ? (
					<TrendingUp
						aria-label="Highest"
						className="size-3.5 shrink-0 text-emerald-600"
					/>
				) : (
					<TrendingDown
						aria-label="Lowest"
						className="size-3.5 shrink-0 text-amber-600"
					/>
				)}
				<bdi className="truncate">{student.name}</bdi>
				<b className="tabular-nums">{pct(student.percent)}</b>
			</span>
		) : null;
	return (
		<div className="flex flex-wrap gap-1.5">
			{chip(data.highest, true)}
			{data.lowest && data.lowest.studentId !== data.highest?.studentId
				? chip(data.lowest, false)
				: null}
		</div>
	);
}

function Callout({
	title,
	body,
	children,
}: {
	title: ReactNode;
	body: ReactNode;
	children?: ReactNode;
}) {
	return (
		<div
			role="note"
			className="flex gap-2 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
		>
			<AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
			<div className="grid min-w-0 flex-1 gap-1">
				<p className="text-sm font-medium">{title}</p>
				<p className="text-xs">{body}</p>
				{children ? (
					<div className="flex flex-wrap gap-2 pt-1">{children}</div>
				) : null}
			</div>
		</div>
	);
}

function missingCallout(data: ResultsSummaryResult) {
	const { missing } = data;
	if (!missing.students) return null;
	const verb = missing.students === 1 ? "has" : "have";
	if (data.subject)
		return {
			title: (
				<>
					{plural(missing.students, "student")} {verb} no{" "}
					<bdi>{data.subject}</bdi> score
				</>
			),
			body: (
				<>
					Their report cards will show a blank for <bdi>{data.subject}</bdi>.
				</>
			),
		};
	const subjects = missing.bySubject.slice(0, 3);
	return {
		title: `${plural(missing.students, "student")} ${verb} incomplete scores`,
		body: (
			<>
				Missing in{" "}
				{subjects.map((row, i) => (
					<span key={row.subject}>
						{i ? ", " : ""}
						<bdi>{row.subject}</bdi> ({row.students})
					</span>
				))}
				{missing.bySubject.length > subjects.length
					? ` and ${plural(missing.bySubject.length - subjects.length, "more subject")}`
					: ""}
				. Positions may change.
			</>
		),
	};
}

/** Transcript card: distribution, high/low and missing scores. The ranked list opens in the review tray. */
export function AssistantResultsCard({
	data,
	expanded,
	trayId,
	onOpen,
}: {
	data: ResultsSummaryResult;
	expanded: boolean;
	trayId: string;
	onOpen: (trigger: HTMLButtonElement) => void;
}) {
	const empty = data.scored === 0;
	const callout = missingCallout(data);
	return (
		<section className="my-2 grid min-w-0 gap-3 rounded-lg border bg-card p-3">
			<CardHead
				icon={<BarChart3 aria-hidden className="size-4" />}
				title={
					<>
						<bdi>{resultsTitle(data)}</bdi> · <bdi>{data.classroom}</bdi>
					</>
				}
				sub={`${data.scored} of ${plural(data.enrolled, "student")} scored${
					data.subject ? "" : " · report-card total"
				}`}
				aside={
					<div className="shrink-0 text-end">
						<p className="text-base font-semibold tabular-nums">
							{pct(data.average)}
						</p>
						<p className="text-[11px] text-muted-foreground">average</p>
					</div>
				}
			/>
			<Chips items={[data.term]} />
			{empty ? (
				<p className="text-sm text-muted-foreground">No scores recorded yet.</p>
			) : (
				<>
					<Distribution data={data} />
					<HighLow data={data} />
				</>
			)}
			{callout ? (
				<Callout title={callout.title} body={callout.body}>
					<a
						href={data.recordHref}
						className={cn(linkButton, warnButton, "min-h-9")}
					>
						Record scores
					</a>
				</Callout>
			) : null}
			{data.ranking.length || data.missing.rows.length ? (
				<Button
					type="button"
					variant="outline"
					size="sm"
					className="min-h-11 justify-self-start"
					aria-expanded={expanded}
					aria-controls={expanded ? trayId : undefined}
					onClick={(event) => onOpen(event.currentTarget)}
				>
					{data.ranking.length ? "Open ranked list" : "Open missing list"}
				</Button>
			) : null}
		</section>
	);
}

function RankRow({ student }: { student: RankedStudent }) {
	return (
		<li className="flex min-w-0 items-center gap-3 py-2">
			<span className="w-7 shrink-0 text-end text-xs tabular-nums text-muted-foreground">
				{student.position}
			</span>
			<span className="min-w-0 flex-1 truncate text-sm">
				<bdi>{student.name}</bdi>
			</span>
			{student.incomplete ? (
				<span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200">
					Incomplete
				</span>
			) : null}
			<span
				aria-hidden
				className="hidden h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted sm:block"
			>
				<span
					className="block h-full rounded-full bg-primary/70"
					style={{ width: `${student.percent}%` }}
				/>
			</span>
			<span className="w-14 shrink-0 text-end text-sm tabular-nums">
				{pct(student.percent)}
			</span>
		</li>
	);
}

/** Students without scores, shared by the results and report card trays. */
export function AssistantMissingList({
	missing,
	recordHref,
}: {
	missing: MissingScores;
	recordHref: string;
}) {
	if (!missing.rows.length) return null;
	return (
		<section className="min-w-0">
			<h4 className="sticky top-0 z-[1] flex justify-between border-b bg-card py-2 text-xs font-medium">
				<span>Missing scores</span>
				<span className="text-muted-foreground">
					{plural(missing.students, "student")}
				</span>
			</h4>
			<ul className="divide-y">
				{missing.rows.map((row) => (
					<li key={row.studentId} className="min-w-0 py-2">
						<p className="truncate text-sm">
							<bdi>{row.name}</bdi>
						</p>
						<p className="truncate text-xs text-muted-foreground">
							{row.subjects.map((subject, i) => (
								<span key={subject}>
									{i ? ", " : ""}
									<bdi>{subject}</bdi>
								</span>
							))}
							{row.missingCount > 1
								? ` · ${plural(row.missingCount, "score")}`
								: ""}
						</p>
					</li>
				))}
			</ul>
			{missing.truncated ? (
				<p className="pt-2 text-xs text-muted-foreground">
					Showing {missing.rows.length} of {missing.students} students.
				</p>
			) : null}
			<a href={recordHref} className={cn(linkButton, "mt-3")}>
				Record scores
			</a>
		</section>
	);
}

/** Ranked list and missing scores, shown in the review tray. */
export function AssistantResultsList({ data }: { data: ResultsSummaryResult }) {
	return (
		<div className="grid min-w-0 gap-4">
			<p className="text-sm text-muted-foreground">
				<bdi>{resultsTitle(data)}</bdi> · <bdi>{data.classroom}</bdi> ·{" "}
				<bdi>{data.term}</bdi>
			</p>
			{data.ranking.length ? (
				<section className="min-w-0">
					<h4 className="sticky top-0 z-[1] flex justify-between border-b bg-card py-2 text-xs font-medium">
						<span>Ranking</span>
						<span className="text-muted-foreground">
							Average {pct(data.average)}
						</span>
					</h4>
					<ol className="divide-y">
						{data.ranking.map((student) => (
							<RankRow key={student.studentId} student={student} />
						))}
					</ol>
					{data.rankingTruncated ? (
						<p className="pt-2 text-xs text-muted-foreground">
							Showing the top {data.ranking.length} of {data.scored} scored
							students.
						</p>
					) : null}
				</section>
			) : null}
			<AssistantMissingList
				missing={data.missing}
				recordHref={data.recordHref}
			/>
		</div>
	);
}

/** Handoff into the existing report card page; nothing is generated here. */
export function AssistantReportCardsCard({
	data,
	expanded,
	trayId,
	onReviewMissing,
}: {
	data: ReportCardsResult;
	expanded: boolean;
	trayId: string;
	onReviewMissing: (trigger: HTMLButtonElement) => void;
}) {
	const { reportCards } = data;
	const selected = reportCards.href.includes("printOrder=");
	return (
		<section className="my-2 grid min-w-0 gap-3 rounded-lg border bg-card p-3">
			<CardHead
				icon={<Printer aria-hidden className="size-4" />}
				title={
					<>
						Report cards · <bdi>{data.classroom}</bdi>
					</>
				}
				sub={`${plural(reportCards.studentCount, "student")} · ${plural(data.subjectCount, "subject")}`}
			/>
			<Chips
				items={[
					data.term,
					...(selected ? [`All ${reportCards.studentCount} selected`] : []),
				]}
			/>
			{data.missingStudents ? (
				<Callout
					title={`${plural(data.missingStudents, "student")} ${data.missingStudents === 1 ? "has" : "have"} incomplete scores`}
					body="Their report cards will print with blanks. Record the missing scores first, or print now."
				>
					<Button
						type="button"
						size="sm"
						variant="outline"
						className={cn("min-h-9", warnButton)}
						aria-expanded={expanded}
						aria-controls={expanded ? trayId : undefined}
						onClick={(event) => onReviewMissing(event.currentTarget)}
					>
						Review missing
					</Button>
				</Callout>
			) : null}
			{reportCards.studentCount ? (
				<div className="flex flex-wrap gap-2">
					<a href={reportCards.href} className={cn(linkButton, primaryLink)}>
						<Printer aria-hidden className="size-4" />
						Open report cards
					</a>
					{reportCards.pdfHref ? (
						<a
							href={reportCards.pdfHref}
							target="_blank"
							rel="noreferrer noopener"
							className={linkButton}
						>
							Preview PDF
						</a>
					) : null}
				</div>
			) : (
				<p className="text-sm text-muted-foreground">
					No students are enrolled in this class.
				</p>
			)}
		</section>
	);
}

export function AssistantResultsScopeNotice({
	data,
}: { data: ResultsScopeDenied }) {
	return (
		<div role="note" className="space-y-3 rounded-lg border bg-muted/40 p-4">
			<div className="flex gap-2">
				<Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
				<div className="min-w-0 space-y-1">
					<p className="text-sm font-medium">Not your class</p>
					<p className="text-sm text-muted-foreground">{data.message}</p>
					{data.request ? (
						<p className="truncate text-xs text-muted-foreground">
							You asked about: <bdi>{data.request}</bdi>
						</p>
					) : null}
				</div>
			</div>
			<div className="grid gap-2 ps-6">
				<p className="text-xs text-muted-foreground">
					{data.classes.length
						? "Your classes"
						: "No classes are assigned to you this term."}
				</p>
				{data.classes.length ? (
					<div className="flex flex-wrap gap-2">
						{data.classes.map((name) => (
							<Button
								key={name}
								type="button"
								variant="outline"
								size="sm"
								className="min-h-9"
								onClick={() => fillComposer(`How did ${name} do this term?`)}
							>
								<bdi>{name}</bdi>
							</Button>
						))}
					</div>
				) : null}
			</div>
		</div>
	);
}
