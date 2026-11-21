"use client";

import { ProgressRing } from "@/components/assessment-recording/subject-rail";
import { useScoreEntry } from "@/components/assessment-recording/use-score-entry";
import { useStudentParams } from "@/hooks/use-student-params";
import {
	getAssessmentDisplayTitle,
	type ResultCell,
	type ResultRow,
	type ResultSubjectTotal,
	type StudentTermRecord,
} from "@school-clerk/assessment-results";
import { Badge } from "@school-clerk/ui/badge";
import { Button } from "@school-clerk/ui/button";
import { cn } from "@school-clerk/ui/cn";
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetTitle,
} from "@school-clerk/ui/sheet";
import { Check, ChevronLeft, ChevronRight, UserRound, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type Row = ResultRow<StudentTermRecord>;

type Props = {
	rows: Row[];
	termId: string;
	publicToken?: string | null;
	publicAccessGrant?: string | null;
	/** Shown when no student matches the search. */
	emptyMessage?: string;
	/** Direction of the school's academic data (names, subjects). */
	dir?: "ltr" | "rtl";
};

function countFilled(cells: ResultCell[]) {
	return cells.filter((cell) => cell.obtained != null).length;
}

function rowProgress(row: Row) {
	let completed = 0;
	let total = 0;
	for (const subjectTotal of row.subjectTotals) {
		completed += countFilled(subjectTotal.cells);
		total += subjectTotal.cells.length;
	}
	return { completed, total };
}

function genderLabel(gender?: string | null) {
	return gender === "Male" ? "M" : gender === "Female" ? "F" : null;
}

/**
 * Phone layout for several subjects at once. A wide score grid cannot show
 * full names beside its columns, so each student is one tappable row with
 * their recording progress; the row opens a sheet holding that student's
 * scores for every selected subject, with Previous/Next to move down the roll.
 */
export function MobileStudentScores({
	rows,
	termId,
	publicToken,
	publicAccessGrant,
	emptyMessage = "No students match the current filters.",
	dir,
}: Props) {
	const [openId, setOpenId] = useState<string | null>(null);
	const listRef = useRef<HTMLOListElement>(null);
	const openIndex = openId
		? rows.findIndex((row) => row.student.id === openId)
		: -1;
	const openRow = openIndex >= 0 ? rows[openIndex] : null;

	if (!rows.length) {
		return (
			<p className="rounded-md border px-4 py-10 text-center text-sm text-muted-foreground">
				{emptyMessage}
			</p>
		);
	}

	return (
		<>
			<p className="px-1 text-xs text-muted-foreground">
				Tap a student to enter their scores.
			</p>
			<ol
				ref={listRef}
				dir={dir}
				aria-label="Students"
				className="divide-y overflow-hidden rounded-md border bg-background"
			>
				{rows.map((row, index) => {
					const progress = rowProgress(row);
					const done =
						progress.total > 0 && progress.completed >= progress.total;
					const gender = genderLabel(row.student.student?.gender);
					return (
						<li key={row.student.id}>
							<button
								type="button"
								data-student-row={row.student.id}
								aria-haspopup="dialog"
								aria-label={`${row.studentName}, ${progress.completed} of ${progress.total} scores. Enter scores`}
								onClick={() => setOpenId(row.student.id)}
								className="flex min-h-14 w-full items-center gap-3 px-3 py-2.5 text-start transition-colors hover:bg-accent/50 active:bg-accent motion-reduce:transition-none"
							>
								<span className="w-6 shrink-0 text-end text-sm tabular-nums text-muted-foreground">
									{index + 1}.
								</span>
								<span className="min-w-0 flex-1">
									<span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
										<span
											className="break-words text-sm font-medium leading-snug"
											dir="auto"
										>
											{row.studentName}
										</span>
										{gender ? (
											<Badge
												variant="outline"
												className="h-5 px-1.5 text-[10px] font-semibold leading-none"
											>
												{gender}
											</Badge>
										) : null}
										{row.student.registrationReviewStatus === "PENDING" ? (
											<Badge
												variant="warning"
												className="h-5 px-1.5 text-[10px]"
											>
												Pending
											</Badge>
										) : null}
									</span>
									<SubjectSummary subjectTotals={row.subjectTotals} />
								</span>
								<span className="flex shrink-0 items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
									{done ? (
										<Check className="size-4 text-green-600" />
									) : (
										<ProgressRing
											completed={progress.completed}
											total={progress.total}
											size={18}
										/>
									)}
									{progress.completed}/{progress.total}
								</span>
								<ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" />
							</button>
						</li>
					);
				})}
			</ol>
			<StudentScoreSheet
				row={openRow}
				index={openIndex}
				count={rows.length}
				termId={termId}
				publicToken={publicToken}
				publicAccessGrant={publicAccessGrant}
				dir={dir}
				onNavigate={(next) => {
					const target = rows[next];
					if (target) setOpenId(target.student.id);
				}}
				onClose={() => {
					const id = openId;
					setOpenId(null);
					return id
						? (listRef.current?.querySelector<HTMLElement>(
								`[data-student-row="${id}"]`,
							) ?? null)
						: null;
				}}
			/>
		</>
	);
}

/** One muted line: each selected subject with its filled count. */
function SubjectSummary({
	subjectTotals,
}: {
	subjectTotals: ResultSubjectTotal[];
}) {
	return (
		<span className="mt-0.5 block truncate text-xs text-muted-foreground">
			{subjectTotals.map((subjectTotal, index) => {
				const filled = countFilled(subjectTotal.cells);
				const total = subjectTotal.cells.length;
				return (
					<span key={subjectTotal.subject.id}>
						{index > 0 ? " · " : null}
						<bdi>{subjectTotal.subject.subject.title}</bdi>{" "}
						<span
							className={cn(
								"tabular-nums",
								total > 0 &&
									filled >= total &&
									"text-green-700 dark:text-green-500",
							)}
						>
							{total ? `${filled}/${total}` : "–"}
						</span>
					</span>
				);
			})}
		</span>
	);
}

/** Height the on-screen keyboard covers, so the sheet can sit above it. */
function useKeyboardInset(active: boolean) {
	const [inset, setInset] = useState(0);

	useEffect(() => {
		const viewport = window.visualViewport;
		if (!active || !viewport) return;
		const update = () => {
			setInset(
				Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop),
			);
		};
		update();
		viewport.addEventListener("resize", update);
		viewport.addEventListener("scroll", update);
		return () => {
			viewport.removeEventListener("resize", update);
			viewport.removeEventListener("scroll", update);
			setInset(0);
		};
	}, [active]);

	return inset;
}

function StudentScoreSheet({
	row,
	index,
	count,
	termId,
	publicToken,
	publicAccessGrant,
	dir,
	onNavigate,
	onClose,
}: {
	dir?: "ltr" | "rtl";
	row: Row | null;
	index: number;
	count: number;
	termId: string;
	publicToken?: string | null;
	publicAccessGrant?: string | null;
	onNavigate: (index: number) => void;
	/** Closes the sheet and returns the row that should get focus back. */
	onClose: () => HTMLElement | null;
}) {
	const open = !!row;
	const bodyRef = useRef<HTMLDivElement>(null);
	const closeRef = useRef<HTMLButtonElement>(null);
	const returnFocusRef = useRef<HTMLElement | null>(null);
	// Score position to focus once the next student renders: the first score
	// after Enter on the last one, or the same position after Previous/Next,
	// so the keyboard stays up and entry continues.
	const focusOnChange = useRef<number | null>(null);
	const keyboardInset = useKeyboardInset(open);
	const { setParams } = useStudentParams();
	const studentId = row?.student.student?.id;
	const rowId = row?.student.id;
	const progress = row ? rowProgress(row) : { completed: 0, total: 0 };
	const hasPrevious = index > 0;
	const hasNext = index >= 0 && index < count - 1;

	useEffect(() => {
		if (!rowId) return;
		bodyRef.current?.scrollTo({ top: 0 });
		const position = focusOnChange.current;
		if (position == null) return;
		focusOnChange.current = null;
		const inputs = bodyRef.current?.querySelectorAll<HTMLInputElement>(
			"input[data-sheet-score]",
		);
		if (!inputs?.length) return;
		inputs[Math.min(position, inputs.length - 1)]?.focus();
	}, [rowId]);

	/** Previous/Next: keep editing the same score position if one is focused. */
	const moveTo = (next: number) => {
		const active = document.activeElement;
		focusOnChange.current =
			active instanceof HTMLInputElement &&
			active.dataset.sheetScore != null &&
			bodyRef.current?.contains(active)
				? Number(active.dataset.sheetScore)
				: null;
		onNavigate(next);
	};

	const focusNextScore = (from: HTMLInputElement) => {
		const inputs = Array.from(
			bodyRef.current?.querySelectorAll<HTMLInputElement>(
				"input[data-sheet-score]",
			) ?? [],
		);
		const next = inputs[inputs.indexOf(from) + 1];
		if (next) {
			next.focus();
			return;
		}
		if (hasNext) {
			focusOnChange.current = 0;
			onNavigate(index + 1);
		} else {
			from.blur();
		}
	};

	let scoreIndex = 0;

	return (
		<Sheet
			open={open}
			onOpenChange={(next) => {
				if (!next) returnFocusRef.current = onClose();
			}}
		>
			<SheetContent
				side="bottom"
				dir={dir}
				hideClose
				aria-describedby={undefined}
				style={{
					bottom: keyboardInset,
					maxHeight: `min(92dvh, calc(100dvh - ${keyboardInset}px - 0.75rem))`,
				}}
				className="z-[101] flex flex-col gap-0 overflow-hidden rounded-t-2xl p-0 duration-200 data-[state=open]:duration-200 data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom motion-reduce:animate-none motion-reduce:transition-none"
				onOpenAutoFocus={(event) => {
					// Keep the keyboard closed until a score is tapped.
					event.preventDefault();
					closeRef.current?.focus();
				}}
				onCloseAutoFocus={(event) => {
					event.preventDefault();
					returnFocusRef.current?.focus();
					returnFocusRef.current = null;
				}}
			>
				{row ? (
					<>
						<header className="shrink-0 border-b px-4 pb-3 pt-3">
							<div
								aria-hidden="true"
								className="mx-auto mb-2 h-1 w-8 rounded-full bg-muted-foreground/40"
							/>
							<div className="flex items-start gap-2">
								<div className="min-w-0 flex-1 pt-1.5">
									<SheetTitle
										className="break-words text-base font-semibold leading-snug"
										dir="auto"
									>
										{row.studentName}
									</SheetTitle>
									<p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
										Student {index + 1} of {count} · {progress.completed}/
										{progress.total} scores
									</p>
								</div>
								{studentId && !publicToken ? (
									<Button
										type="button"
										variant="ghost"
										size="icon"
										className="size-11 shrink-0"
										aria-label={`Open ${row.studentName} overview`}
										onClick={() => {
											onClose();
											setParams({
												studentViewId: studentId,
												studentViewTab: "academics",
												studentViewTermId: termId ?? null,
												studentTermSheetId: row.student.id,
											});
										}}
									>
										<UserRound className="size-5" />
									</Button>
								) : null}
								<SheetClose asChild>
									<Button
										ref={closeRef}
										type="button"
										variant="ghost"
										size="icon"
										className="size-11 shrink-0"
										aria-label="Close scores"
									>
										<X className="size-5" />
									</Button>
								</SheetClose>
							</div>
						</header>
						<div
							ref={bodyRef}
							className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
						>
							{row.subjectTotals.map((subjectTotal) => {
								const filled = countFilled(subjectTotal.cells);
								const total = subjectTotal.cells.length;
								return (
									<section
										key={subjectTotal.subject.id}
										aria-label={subjectTotal.subject.subject.title}
									>
										<h3 className="sticky top-0 z-10 flex items-center gap-2 border-b bg-muted px-4 py-2 text-sm font-semibold">
											<span className="min-w-0 flex-1 break-words" dir="auto">
												{subjectTotal.subject.subject.title}
											</span>
											<span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
												{total ? `${filled}/${total}` : "No columns"}
											</span>
										</h3>
										{total ? (
											<div className="divide-y">
												{subjectTotal.cells.map((cell) => {
													const position = scoreIndex++;
													return (
														<SheetScoreField
															key={`${row.student.id}-${cell.assessment.id}`}
															cell={cell}
															position={position}
															studentName={row.studentName}
															subjectTitle={subjectTotal.subject.subject.title}
															studentTermFormId={row.student.id}
															studentId={studentId ?? undefined}
															departmentSubjectId={subjectTotal.subject.id}
															publicToken={publicToken}
															publicAccessGrant={publicAccessGrant}
															onEnter={focusNextScore}
														/>
													);
												})}
											</div>
										) : (
											<p className="px-4 py-3 text-sm text-muted-foreground">
												This subject has no assessment columns yet.
											</p>
										)}
									</section>
								);
							})}
						</div>
						<footer
							className={cn(
								"grid shrink-0 grid-cols-2 gap-2 border-t px-4 pt-3",
								keyboardInset
									? "pb-3"
									: "pb-[max(0.75rem,env(safe-area-inset-bottom))]",
							)}
						>
							<Button
								type="button"
								variant="outline"
								className="h-11 gap-1.5"
								disabled={!hasPrevious}
								// Keep the keyboard (and focused score) while moving on.
								onMouseDown={(event) => event.preventDefault()}
								onClick={() => moveTo(index - 1)}
							>
								<ChevronLeft className="size-4 rtl:rotate-180" />
								Previous
							</Button>
							<Button
								type="button"
								className="h-11 gap-1.5"
								disabled={!hasNext}
								onMouseDown={(event) => event.preventDefault()}
								onClick={() => moveTo(index + 1)}
							>
								Next
								<ChevronRight className="size-4 rtl:rotate-180" />
							</Button>
						</footer>
					</>
				) : null}
			</SheetContent>
		</Sheet>
	);
}

function SheetScoreField({
	cell,
	position,
	studentName,
	subjectTitle,
	studentTermFormId,
	studentId,
	departmentSubjectId,
	publicToken,
	publicAccessGrant,
	onEnter,
}: {
	cell: ResultCell;
	position: number;
	studentName: string;
	subjectTitle: string;
	studentTermFormId: string;
	studentId: string | undefined;
	departmentSubjectId: string;
	publicToken?: string | null;
	publicAccessGrant?: string | null;
	onEnter: (from: HTMLInputElement) => void;
}) {
	const { assessment } = cell;
	const title = getAssessmentDisplayTitle(assessment);
	const inputId = `sheet-score-${studentTermFormId}-${assessment.id}`;
	const {
		localValue,
		invalidReason,
		justSaved,
		saveFailed,
		saveRetrying,
		statusMessage,
		updateValue,
		restoreSavedValue,
		flush,
	} = useScoreEntry({
		assessmentId: assessment.id,
		obtainable: assessment.obtainable,
		studentTermFormId,
		studentId,
		departmentSubjectId,
		publicToken,
		publicAccessGrant,
		result: cell.result,
	});

	return (
		<div className="flex items-center gap-3 px-4 py-2">
			<label htmlFor={inputId} className="min-w-0 flex-1">
				<span className="block break-words text-sm leading-snug" dir="auto">
					{title}
				</span>
				<span
					className={cn(
						"block text-xs",
						statusMessage
							? saveRetrying && !invalidReason
								? "text-amber-700 dark:text-amber-500"
								: "text-destructive"
							: "text-muted-foreground",
					)}
				>
					{statusMessage ??
						(assessment.obtainable != null
							? `Out of ${assessment.obtainable}`
							: "No maximum")}
				</span>
			</label>
			<div className="relative w-24 shrink-0">
				<input
					id={inputId}
					data-sheet-score={position}
					type="text"
					inputMode="decimal"
					enterKeyHint="next"
					autoComplete="off"
					aria-label={`${studentName}, ${subjectTitle} ${title} (${assessment.obtainable ?? "-"})`}
					aria-invalid={saveFailed || Boolean(invalidReason)}
					value={localValue}
					placeholder="–"
					onChange={(event) => updateValue(event.target.value)}
					onFocus={(event) => {
						event.currentTarget.select();
						const input = event.currentTarget;
						// Wait for the keyboard to settle before revealing the field.
						setTimeout(() => input.scrollIntoView({ block: "nearest" }), 250);
					}}
					onBlur={flush}
					onKeyDown={(event) => {
						if (event.key === "Escape") {
							event.preventDefault();
							event.stopPropagation();
							restoreSavedValue();
							return;
						}
						if (event.key === "Enter") {
							event.preventDefault();
							onEnter(event.currentTarget);
						}
					}}
					className={cn(
						"h-11 w-full rounded-md border bg-background px-3 pe-7 text-center text-base tabular-nums outline-none transition-colors focus:border-ring focus:ring-2 focus:ring-ring/30 motion-reduce:transition-none",
						(saveFailed || invalidReason) &&
							"border-destructive text-destructive",
						saveRetrying &&
							!invalidReason &&
							"border-amber-400/70 bg-amber-50/60 dark:border-amber-500/50 dark:bg-amber-950/20",
					)}
				/>
				{justSaved ? (
					<Check
						aria-hidden="true"
						className="pointer-events-none absolute end-2 top-1/2 size-4 -translate-y-1/2 text-green-600"
					/>
				) : null}
			</div>
		</div>
	);
}
