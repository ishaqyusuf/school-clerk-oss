"use client";

import { useTRPC } from "@/trpc/client";
import { Badge } from "@school-clerk/ui/badge";
import { Button } from "@school-clerk/ui/button";
import { Checkbox } from "@school-clerk/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@school-clerk/ui/dialog";
import {
	Drawer,
	DrawerContent,
	DrawerDescription,
	DrawerFooter,
	DrawerHeader,
	DrawerTitle,
} from "@school-clerk/ui/drawer";
import { useMediaQuery } from "@school-clerk/ui/hooks/use-media-query";
import { RadioGroup, RadioGroupItem } from "@school-clerk/ui/radio-group";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { CheckField } from "./choice-select";

type Props = {
	studentId: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onMerged: (primaryId: string, mergedIds: string[]) => void;
};

/**
 * Finds students with names similar to one profile, lets the reviewer pick
 * which copies are the same person and which record stays, and merges them.
 * Opens as a dialog on desktop and a bottom sheet on phones.
 */
export function MergeStudents(props: Props) {
	const desktop = useMediaQuery("(min-width: 1024px)");
	const title = "Merge duplicate students";
	const description =
		"Tick the copies that are the same student and choose the record to keep.";
	if (desktop)
		return (
			<Dialog open={props.open} onOpenChange={props.onOpenChange}>
				<DialogContent className="max-h-[85dvh] max-w-2xl overflow-y-auto">
					<DialogHeader>
						<DialogTitle>{title}</DialogTitle>
						<DialogDescription>{description}</DialogDescription>
					</DialogHeader>
					{props.open && (
						<MergeBody
							{...props}
							footer={(node) => <DialogFooter>{node}</DialogFooter>}
						/>
					)}
				</DialogContent>
			</Dialog>
		);
	return (
		<Drawer open={props.open} onOpenChange={props.onOpenChange}>
			<DrawerContent className="max-h-[90dvh]">
				<DrawerHeader className="text-left">
					<DrawerTitle>{title}</DrawerTitle>
					<DrawerDescription>{description}</DrawerDescription>
				</DrawerHeader>
				<div className="overflow-y-auto overscroll-contain px-4">
					{props.open && (
						<MergeBody
							{...props}
							footer={(node) => (
								<DrawerFooter className="px-0">{node}</DrawerFooter>
							)}
						/>
					)}
				</div>
			</DrawerContent>
		</Drawer>
	);
}

function MergeBody({
	studentId,
	onOpenChange,
	onMerged,
	footer,
}: Props & { footer: (node: ReactNode) => ReactNode }) {
	const trpc = useTRPC();
	const queryClient = useQueryClient();
	const candidates = useQuery(
		trpc.students.mergeCandidates.queryOptions({ studentId }),
	);
	const list = candidates.data?.candidates ?? [];
	const [included, setIncluded] = useState<Set<string>>(new Set());
	const [primary, setPrimary] = useState<string>();
	// Start with the exact-name copies ticked and the richest history as primary.
	useEffect(() => {
		if (!list.length || primary) return;
		const exact = list.filter(
			(candidate) => candidate.id === studentId || candidate.score === 100,
		);
		setIncluded(new Set(exact.map((candidate) => candidate.id)));
		const best = [...exact].sort(
			(left, right) => right.historyScore - left.historyScore,
		)[0];
		setPrimary(best?.id ?? studentId);
	}, [list, primary, studentId]);
	const duplicates = [...included].filter((id) => id !== primary);
	const ready = Boolean(primary && included.has(primary) && duplicates.length);
	const [keep, setKeep] = useState<Record<string, string>>({});
	const [acceptArchive, setAcceptArchive] = useState(false);
	const request = {
		primaryStudentId: primary ?? "",
		duplicateStudentIds: duplicates,
		keepTermForms: keep,
		acceptArchive,
	};
	const preview = useQuery(
		trpc.students.previewProfileMerge.queryOptions(request, {
			enabled: ready,
			placeholderData: (previous) => previous,
		}),
	);
	const shared = ready ? (preview.data?.sharedTerms ?? []) : [];
	// Default each shared term to the kept record's sheet; the reviewer can change it.
	useEffect(() => {
		const missing = shared.filter((term) => !keep[term.sessionTermId]);
		if (!missing.length) return;
		setKeep((previous) => {
			const next = { ...previous };
			for (const term of missing)
				next[term.sessionTermId] =
					term.sheets.find((sheet) => sheet.studentId === primary)
						?.termFormId ??
					term.sheets[0]?.termFormId ??
					"";
			return next;
		});
	}, [shared, keep, primary]);
	const merge = useMutation(
		trpc.students.mergeProfiles.mutationOptions({
			onSuccess(result) {
				void queryClient.invalidateQueries({
					queryKey: trpc.students.pathKey(),
				});
				onMerged(result.primaryStudentId, result.mergedStudentIds);
				onOpenChange(false);
			},
		}),
	);
	const primaryName = list.find((candidate) => candidate.id === primary)?.name;

	if (candidates.isPending)
		return (
			<p className="py-6 text-muted-foreground text-sm">
				Finding similar names…
			</p>
		);
	if (candidates.isError)
		return (
			<p role="alert" className="py-6 text-destructive text-sm">
				{candidates.error.message}
			</p>
		);
	if (list.length < 2)
		return (
			<p className="py-6 text-muted-foreground text-sm">
				No other student has a similar name.
			</p>
		);

	return (
		<div className="grid gap-3 pb-2">
			<RadioGroup
				value={primary}
				onValueChange={setPrimary}
				aria-label="Record to keep"
				className="grid gap-2"
			>
				{list.map((candidate) => {
					const checked = included.has(candidate.id);
					return (
						<div
							key={candidate.id}
							className="grid gap-2 rounded-lg border p-3 data-[primary=true]:border-primary"
							data-primary={primary === candidate.id}
						>
							<div className="flex flex-wrap items-center gap-2">
								<Checkbox
									id={`merge-${candidate.id}`}
									checked={checked}
									aria-label={`Include ${candidate.name}`}
									onCheckedChange={(value) =>
										setIncluded((previous) => {
											const next = new Set(previous);
											if (value === true) next.add(candidate.id);
											else next.delete(candidate.id);
											return next;
										})
									}
								/>
								<label
									htmlFor={`merge-${candidate.id}`}
									className="font-medium"
									dir="auto"
								>
									{candidate.name}
								</label>
								{candidate.id === studentId && (
									<Badge variant="secondary">This row's match</Badge>
								)}
								{candidate.score < 100 && (
									<Badge variant="outline">Similar name</Badge>
								)}
								<span className="ml-auto flex items-center gap-1.5 text-xs">
									<RadioGroupItem
										id={`keep-${candidate.id}`}
										value={candidate.id}
										disabled={!checked}
									/>
									<label htmlFor={`keep-${candidate.id}`}>
										Keep this record
									</label>
								</span>
							</div>
							<p className="text-muted-foreground text-xs">
								{candidate.currentClass
									? `Current term: ${candidate.currentClass}`
									: "Not enrolled in the current term"}{" "}
								· {candidate.counts.payments} payments ·{" "}
								{candidate.counts.charges} charges · {candidate.counts.results}{" "}
								results
							</p>
							{candidate.terms.length > 0 ? (
								<ul className="flex flex-wrap gap-1">
									{candidate.terms.map((term) => (
										<li key={term.termFormId}>
											<Badge variant="outline" className="font-normal">
												<bdi>{term.term}</bdi>
												{term.classroom && (
													<>
														{" · "}
														<bdi>{term.classroom}</bdi>
													</>
												)}
											</Badge>
										</li>
									))}
								</ul>
							) : (
								<p className="text-muted-foreground text-xs">No term sheets</p>
							)}
						</div>
					);
				})}
			</RadioGroup>
			{shared.length > 0 && (
				<section aria-label="Sheets in the same term" className="grid gap-2">
					<h3 className="font-medium text-sm">Choose the sheet to keep</h3>
					<p className="text-muted-foreground text-xs">
						These copies are enrolled in the same term. Charges move to the kept
						sheet. Results and attendance stay with the removed sheet as an
						archive.
					</p>
					{shared.map((term) => (
						<fieldset
							key={term.sessionTermId}
							className="grid gap-1 rounded-md border p-2"
						>
							<legend className="px-1 text-xs font-medium">
								<bdi>{term.term}</bdi>
							</legend>
							<RadioGroup
								value={keep[term.sessionTermId] ?? ""}
								onValueChange={(value) =>
									setKeep((previous) => ({
										...previous,
										[term.sessionTermId]: value,
									}))
								}
							>
								{term.sheets.map((sheet) => (
									<div
										key={sheet.termFormId}
										className="flex items-start gap-2 text-sm"
									>
										<RadioGroupItem
											id={`sheet-${sheet.termFormId}`}
											value={sheet.termFormId}
											className="mt-0.5"
										/>
										<label
											htmlFor={`sheet-${sheet.termFormId}`}
											className="grid"
										>
											<span>
												<bdi>{sheet.classroom ?? "No class"}</bdi>
												{" · "}
												<bdi className="text-muted-foreground">
													{sheet.studentName}
												</bdi>
												{sheet.studentId === primary && (
													<Badge variant="secondary" className="ml-1">
														Kept record
													</Badge>
												)}
											</span>
											<span className="text-muted-foreground text-xs">
												{sheet.results} results · {sheet.attendance} attendance
												· {sheet.charges} charges
											</span>
										</label>
									</div>
								))}
							</RadioGroup>
						</fieldset>
					))}
					{(preview.data?.archive.results ?? 0) +
						(preview.data?.archive.attendance ?? 0) >
						0 && (
						<CheckField
							checked={acceptArchive}
							onCheckedChange={setAcceptArchive}
						>
							Archive {preview.data?.archive.results} results and{" "}
							{preview.data?.archive.attendance} attendance records on the
							removed
							{preview.data?.archive.sheets === 1 ? " sheet" : " sheets"}. They
							are kept but no longer appear for the student.
						</CheckField>
					)}
				</section>
			)}
			{ready && preview.data && (
				<div className="rounded-md bg-muted/40 p-3 text-sm">
					{preview.data.canMerge ? (
						<p>
							Moves {preview.data.moves.terms} term sheets,{" "}
							{preview.data.moves.payments} payments,{" "}
							{preview.data.moves.charges} charges and{" "}
							{preview.data.moves.results} results to{" "}
							<bdi className="font-medium">{primaryName}</bdi>, then removes{" "}
							{duplicates.length} duplicate{" "}
							{duplicates.length === 1 ? "record" : "records"}.
							{preview.data.archive.sheets > 0 &&
								` ${preview.data.archive.sheets} same-term ${preview.data.archive.sheets === 1 ? "sheet is" : "sheets are"} archived and ${preview.data.archive.chargesMoved} charges move to the kept ${preview.data.archive.sheets === 1 ? "sheet" : "sheets"}.`}
						</p>
					) : (
						<ul role="alert" className="grid gap-1 text-destructive">
							{preview.data.conflicts.map((conflict) => (
								<li key={conflict}>{conflict}</li>
							))}
						</ul>
					)}
				</div>
			)}
			{preview.isError && (
				<p role="alert" className="text-destructive text-sm">
					{preview.error.message}
				</p>
			)}
			{merge.error && (
				<p role="alert" className="text-destructive text-sm">
					{merge.error.message}
				</p>
			)}
			{footer(
				<>
					<Button variant="outline" onClick={() => onOpenChange(false)}>
						Cancel
					</Button>
					<Button
						disabled={
							!ready || !preview.data?.canMerge || merge.isPending || !primary
						}
						onClick={() =>
							primary && merge.mutate({ ...request, primaryStudentId: primary })
						}
					>
						{merge.isPending
							? "Merging…"
							: `Merge ${duplicates.length || ""} into ${primaryName ?? "primary"}`}
					</Button>
				</>,
			)}
		</div>
	);
}
