"use client";

import {
	focusScoreCell,
	getScoreGridMove,
} from "@/components/assessment-recording/score-entry";
import {
	type ScoreResult,
	useScoreEntry,
} from "@/components/assessment-recording/use-score-entry";
import { cn } from "@school-clerk/ui/cn";
import { TableCell } from "@school-clerk/ui/table";
import { Check } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";

type Props = {
	assessmentId: number;
	obtainable: number | null;
	studentTermFormId: string;
	studentId: string | undefined;
	departmentSubjectId: string;
	dividerClass?: string;
	publicToken?: string | null;
	publicAccessGrant?: string | null;
	result?: ScoreResult | null;
	/** Grid position for keyboard entry (Enter/arrows move between cells). */
	gridRow?: number;
	gridCol?: number;
	/** Accessible name, e.g. "Student name, Exam (100)". */
	label?: string;
	/** Cell width classes; defaults to the compact 70px column. */
	widthClass?: string;
};

export const AssessmentResultsScoreCell = memo(
	function AssessmentResultsScoreCell({
		assessmentId,
		obtainable,
		studentTermFormId,
		studentId,
		departmentSubjectId,
		dividerClass,
		publicToken,
		publicAccessGrant,
		result,
		gridRow,
		gridCol,
		label,
		widthClass = "w-[70px] min-w-[70px] max-w-[70px]",
	}: Props) {
		const [isEditing, setIsEditing] = useState(false);
		const inputRef = useRef<HTMLInputElement>(null);
		const {
			localValue,
			invalidReason,
			justSaved,
			saveFailed,
			saveRetrying,
			statusMessage: cellTitle,
			updateValue,
			restoreSavedValue,
			flush,
		} = useScoreEntry({
			assessmentId,
			obtainable,
			studentTermFormId,
			studentId,
			departmentSubjectId,
			publicToken,
			publicAccessGrant,
			result,
		});
		const gridProps =
			gridRow != null && gridCol != null
				? { "data-score-row": gridRow, "data-score-col": gridCol }
				: {};

		useEffect(() => {
			if (!isEditing) return;
			inputRef.current?.focus();
			inputRef.current?.select();
		}, [isEditing]);

		const saveStateClassName = saveFailed
			? "border border-destructive"
			: saveRetrying
				? "border border-amber-400/70 bg-amber-50/60 dark:border-amber-500/50 dark:bg-amber-950/20"
				: undefined;
		const invalidClassName = invalidReason ? "text-destructive" : undefined;

		if (!isEditing) {
			return (
				<TableCell
					className={cn(
						widthClass,
						"cursor-pointer border-l p-0 text-center transition-colors hover:bg-accent/50",
						dividerClass,
						saveStateClassName,
					)}
					onClick={() => setIsEditing(true)}
				>
					<div
						{...gridProps}
						role={gridRow != null ? "button" : undefined}
						tabIndex={gridRow != null ? 0 : undefined}
						aria-label={label}
						onFocus={() => setIsEditing(true)}
						className="flex h-full min-h-9 w-full items-center justify-center px-1 py-2 outline-none"
					>
						<span
							className={cn(
								"text-sm",
								localValue === "" && "text-muted-foreground",
								invalidClassName,
							)}
							title={cellTitle}
						>
							{localValue !== "" ? localValue : "-"}
						</span>
					</div>
				</TableCell>
			);
		}

		return (
			<TableCell
				className={cn(
					widthClass,
					"border-l p-0 text-center",
					dividerClass,
					saveStateClassName,
				)}
			>
				<div className="relative flex min-h-9 w-full items-center">
					<input
						{...gridProps}
						ref={inputRef}
						type="text"
						inputMode="decimal"
						autoComplete="off"
						aria-label={label}
						aria-invalid={saveFailed || Boolean(invalidReason)}
						title={cellTitle}
						className={cn(
							"h-9 w-full min-w-0 bg-transparent px-0 pr-5 text-center text-sm outline-none",
							"border-0 focus:bg-accent/40 focus:ring-0 focus-visible:ring-0",
							gridRow != null && "[@media(any-pointer:coarse)]:text-base",
							invalidClassName,
						)}
						value={localValue}
						onBlur={() => {
							// Leaving the cell sends right away; the outbox keeps retrying.
							flush();
							setTimeout(() => setIsEditing(false), 200);
						}}
						onChange={(event) => updateValue(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Escape") {
								event.preventDefault();
								restoreSavedValue();
								return;
							}
							const move = getScoreGridMove(event.key, event.shiftKey);
							if (move && focusScoreCell(event.currentTarget, move)) {
								event.preventDefault();
							}
						}}
						placeholder="-"
					/>
					{justSaved ? (
						<div className="pointer-events-none absolute right-1 top-1/2 flex size-4 -translate-y-1/2 items-center justify-center">
							<Check className="size-3 text-green-500" />
						</div>
					) : null}
				</div>
			</TableCell>
		);
	},
);
