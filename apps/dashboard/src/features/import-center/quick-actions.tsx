"use client";

import { useAuth } from "@/hooks/use-auth";
import { useTRPC } from "@/trpc/client";
import { Badge } from "@school-clerk/ui/badge";
import { Button } from "@school-clerk/ui/button";
import { Input } from "@school-clerk/ui/input";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
	accountDefaults,
	type ImportDraft,
	type ImportRow,
	personKey,
	splitStaffTitle,
	splitStudentName,
	termLabel,
} from "./model";
import type { ImportReview } from "./use-import-review";
import { ChoiceSelect } from "./choice-select";

const needsAccount = "Select a finance account.";

function errorText(error: unknown, fallback: string) {
	return error instanceof Error ? error.message : fallback;
}

/**
 * One banner per payment type whose rows have no finance account, with a
 * one-click account creation or a single choice for every affected row.
 */
export function AccountNeeds({
	draft,
	review,
}: {
	draft: ImportDraft;
	review: ImportReview;
}) {
	const trpc = useTRPC();
	const queryClient = useQueryClient();
	const [pending, setPending] = useState<string>();
	const [error, setError] = useState<string>();
	if (!review.verified) return null;
	const groups = new Map<keyof typeof accountDefaults, ImportRow[]>();
	const streams = new Map<
		string,
		{ id: string; name: string; accountType: string }
	>();
	for (const row of draft.rows) {
		const match = review.verified.get(row.lineNumber);
		for (const stream of match?.data.streams ?? [])
			streams.set(stream.id, stream);
		if (
			!row.type ||
			draft.decisions[row.id]?.skipped ||
			review.receipts.has(row.id) ||
			!match?.row.blockers.includes(needsAccount)
		)
			continue;
		groups.set(row.type, [...(groups.get(row.type) ?? []), row]);
	}
	if (!groups.size) return null;
	return (
		<>
			{[...groups].map(([type, rows]) => {
				const account = accountDefaults[type];
				const existing = [...streams.values()].filter(
					(stream) => stream.accountType === account.accountType,
				);
				const ids = rows.map((row) => row.id);
				return (
					<section
						key={type}
						aria-label={`${account.label} rows without a finance account`}
						className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-sm"
					>
						<p className="min-w-0">
							{rows.length} {account.label}{" "}
							{rows.length === 1 ? "row needs" : "rows need"} a finance account.
						</p>
						<div className="flex flex-wrap items-center gap-2">
							{existing.length > 0 && (
								<ChoiceSelect
									compact
									label={`Use an existing account for ${account.label} rows`}
									placeholder="Use existing account…"
									value=""
									onValueChange={(value) =>
										review.decideMany(ids, {
											streamId: value,
											itemId: undefined,
										})
									}
									options={existing.map((stream) => ({
										value: stream.id,
										label: stream.name,
									}))}
								/>
							)}
							<Button
								size="sm"
								disabled={pending === type}
								onClick={async () => {
									setPending(type);
									setError(undefined);
									try {
										const stream =
											await review.client.finance.createStream.mutate({
												name: account.name,
												accountType: account.accountType,
											});
										void queryClient.invalidateQueries({
											queryKey: trpc.finance.getStreams.queryKey(),
										});
										review.decideMany(ids, {
											streamId: stream.id,
											itemId: undefined,
										});
									} catch (cause) {
										setError(
											errorText(cause, "The account could not be created."),
										);
									} finally {
										setPending(undefined);
									}
								}}
							>
								{pending === type
									? "Creating…"
									: `Create “${account.name}” account`}
							</Button>
						</div>
						{error && (
							<p role="alert" className="basis-full text-destructive text-xs">
								{error}
							</p>
						)}
					</section>
				);
			})}
		</>
	);
}

function useClassrooms() {
	const trpc = useTRPC();
	const query = useQuery(
		trpc.classrooms.getCurrentSessionClassroom.queryOptions(),
	);
	return (query.data?.data ?? []) as Array<{ id: string; displayName: string }>;
}

/**
 * Shows who a student payment row is matched to, with the class in the
 * payment's term and the current term. Unmatched rows and matched students
 * without a sheet in the payment's term get a class dropdown that adds them.
 */
export function StudentMatch({
	row,
	draft,
	review,
}: {
	row: ImportRow;
	draft: ImportDraft;
	review: ImportReview;
}) {
	const auth = useAuth();
	const classrooms = useClassrooms();
	const [classroom, setClassroom] = useState("");
	const [gender, setGender] = useState<"" | "Male" | "Female">("");
	const [typedSurname, setTypedSurname] = useState("");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string>();
	const match = review.verified?.get(row.lineNumber);
	if (
		row.category !== "Student payments" ||
		!match ||
		review.receipts.has(row.id)
	)
		return null;
	if (draft.decisions[row.id]?.skipped) return null;
	const terms = review.context?.terms ?? [];
	const feeTermId = review.plan.scopes.get(row.id)?.fee ?? null;
	const feeTerm = terms.find((term) => term.id === feeTermId);
	const currentSessionId = auth.profile?.sessionId;
	const currentTermId = auth.profile?.termId;
	const currentTerm = terms.find((term) => term.id === currentTermId);
	const currentName = currentTerm?.title ?? "this term";
	const person = match.data.counterparties.find(
		(candidate) => candidate.id === match.row.counterpartyId,
	);
	const isForm = row.type === "ENTRANCE_FORM";
	const key = personKey(row.name);
	// Every row for the same person, so one action links and enrolls them all.
	const sameName = draft.rows.filter(
		(other) =>
			other.category === "Student payments" &&
			personKey(other.name) === key &&
			!draft.decisions[other.id]?.skipped &&
			!review.receipts.has(other.id),
	);
	const newAdmission = sameName.some((other) => other.type === "ENTRANCE_FORM");
	const canAddTo = (termId: string | null | undefined) =>
		Boolean(
			termId &&
				currentSessionId &&
				terms.find((term) => term.id === termId)?.sessionId ===
					currentSessionId,
		);

	async function run(action: () => Promise<void>) {
		setPending(true);
		setError(undefined);
		try {
			await action();
		} catch (cause) {
			setError(errorText(cause, "The student could not be added."));
		} finally {
			setPending(false);
		}
	}

	const classSelect = (
		<ChoiceSelect
			compact
			label={`Class for ${row.name}`}
			placeholder="Choose class…"
			value={classroom}
			disabled={pending}
			onValueChange={setClassroom}
			options={classrooms.map((option) => ({
				value: option.id,
				label: option.displayName,
			}))}
		/>
	);
	const errorLine = error && (
		<p role="alert" className="basis-full text-destructive text-xs">
			{error}
		</p>
	);

	if (person) {
		const enrolledForPayment = Boolean(match.row.studentTermFormId);
		return (
			<div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
				<span className="text-muted-foreground">Matched</span>
				<span className="font-medium" dir="auto">
					{person.name}
				</span>
				{enrolledForPayment && (
					<span className="text-muted-foreground">
						· <bdi>{person.detail}</bdi>
					</span>
				)}
				<Badge variant="outline" className="font-normal">
					{person.currentClass ? (
						<>
							<bdi>{currentName}</bdi>: <bdi>{person.currentClass}</bdi>
						</>
					) : (
						<>
							Not enrolled in <bdi>{currentName}</bdi>
						</>
					)}
				</Badge>
				{isForm && <Badge variant="secondary">New admission</Badge>}
				{!enrolledForPayment &&
					canAddTo(feeTermId) &&
					feeTerm &&
					currentSessionId && (
						<span className="flex flex-wrap items-center gap-1">
							<span className="text-muted-foreground">
								Not in <bdi>{termLabel(feeTerm)}</bdi> ·
							</span>
							{classSelect}
							<Button
								size="sm"
								variant="outline"
								className="h-8"
								disabled={!classroom || pending}
								onClick={() =>
									run(async () => {
										await review.client.academics.entrollStudentToTerm.mutate({
											studentId: person.id,
											classroomDepartmentId: classroom,
											schoolSessionId: currentSessionId,
											sessionTermId: feeTerm.id,
											classifyFirstAdmission: isForm,
										});
										review.retry();
									})
								}
							>
								{pending ? "Enrolling…" : "Enroll"}
							</Button>
						</span>
					)}
				{errorLine}
			</div>
		);
	}

	const exact = match.row.candidates.filter(
		(candidate) => candidate.score === 100,
	);
	const similar = match.row.candidates.length;
	const split = splitStudentName(row.name);
	const { name } = split;
	// One-word source names need a surname typed here before the student exists.
	const needsSurname = !split.surname;
	const surname = split.surname || typedSurname.trim();
	// A one-word name may be several children, so only this row is linked.
	const unlinked = (needsSurname ? [row] : sameName).filter(
		(other) => !review.verified?.get(other.lineNumber)?.row.counterpartyId,
	);
	const termIds = [
		...new Set(
			unlinked.flatMap((other) => {
				const fee = review.plan.scopes.get(other.id)?.fee;
				return fee ? [fee] : [];
			}),
		),
	];
	const blocked = exact.length
		? "Choose the right one in Review row"
		: !termIds.length || !termIds.every(canAddTo)
			? "Payment term is outside the current session · use Review row"
			: null;
	return (
		<div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
			<Badge variant="outline" className="border-amber-500/50 font-normal">
				{exact.length > 1
					? `${exact.length} students share this name`
					: "No match found"}
			</Badge>
			{similar > 0 && !exact.length && (
				<span className="text-muted-foreground">
					{similar} similar {similar === 1 ? "name" : "names"} in Review row
				</span>
			)}
			{newAdmission && <Badge variant="secondary">New admission</Badge>}
			{blocked ? (
				<span className="text-muted-foreground">{blocked}</span>
			) : (
				<span className="flex flex-wrap items-center gap-1">
					{needsSurname && (
						<Input
							className="h-8 w-32 text-xs"
							dir="auto"
							aria-label={`Surname for ${row.name}`}
							placeholder="Surname…"
							value={typedSurname}
							disabled={pending}
							onChange={(event) => setTypedSurname(event.target.value)}
						/>
					)}
					<ChoiceSelect
						compact
						label={`Gender for ${row.name}`}
						placeholder="Gender…"
						value={gender}
						disabled={pending}
						onValueChange={(value) => setGender(value as typeof gender)}
						options={[
							{ value: "Male", label: "Male" },
							{ value: "Female", label: "Female" },
						]}
					/>
					{classSelect}
					<Button
						size="sm"
						variant="outline"
						className="h-8"
						disabled={
							!classroom ||
							!gender ||
							!surname ||
							pending ||
							!currentSessionId ||
							!currentTermId
						}
						onClick={() =>
							run(async () => {
								if (!currentSessionId || !gender) return;
								const student =
									await review.client.students.createStudent.mutate({
										name,
										surname,
										gender,
										classRoomId: classroom,
										admissionType: newAdmission
											? "NEW_ADMISSION"
											: "UNCLASSIFIED",
										termForms: termIds.map((sessionTermId) => ({
											sessionTermId,
											schoolSessionId: currentSessionId,
										})),
									});
								review.decideMany(
									unlinked.map((other) => other.id),
									{ counterpartyId: student.id },
								);
							})
						}
					>
						{pending
							? "Adding…"
							: unlinked.length > 1
								? `Add student (${unlinked.length} rows)`
								: "Add student"}
					</Button>
				</span>
			)}
			{errorLine}
		</div>
	);
}

/**
 * Shows who a salary row is matched to. Unmatched rows offer a one-click
 * staff profile that every salary row with the same name is linked to.
 */
export function StaffMatch({
	row,
	draft,
	review,
}: {
	row: ImportRow;
	draft: ImportDraft;
	review: ImportReview;
}) {
	const auth = useAuth();
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string>();
	const match = review.verified?.get(row.lineNumber);
	if (
		row.category !== "Salaries" ||
		!match ||
		review.receipts.has(row.id) ||
		draft.decisions[row.id]?.skipped
	)
		return null;
	const person = match.data.counterparties.find(
		(candidate) => candidate.id === match.row.counterpartyId,
	);
	if (person)
		return (
			<div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 text-xs">
				<span className="text-muted-foreground">Matched</span>
				<span className="font-medium" dir="auto">
					{person.name}
				</span>
				{person.detail && (
					<span className="text-muted-foreground">· {person.detail}</span>
				)}
			</div>
		);
	const key = personKey(row.name);
	const unlinked = draft.rows.filter(
		(other) =>
			other.category === "Salaries" &&
			personKey(other.name) === key &&
			!draft.decisions[other.id]?.skipped &&
			!review.receipts.has(other.id) &&
			!review.verified?.get(other.lineNumber)?.row.counterpartyId,
	);
	const similar = match.row.candidates.length;
	const exact = match.row.candidates.some(
		(candidate) => candidate.score === 100,
	);
	const admin = auth.role?.toLowerCase() === "admin";
	const { name, title } = splitStaffTitle(row.name);
	return (
		<div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
			<Badge variant="outline" className="border-amber-500/50 font-normal">
				{exact ? "Several staff share this name" : "No match found"}
			</Badge>
			{similar > 0 && !exact && (
				<span className="text-muted-foreground">
					{similar} possible {similar === 1 ? "match" : "matches"} in Review row
				</span>
			)}
			{admin && !exact && name && (
				<Button
					size="sm"
					variant="outline"
					className="h-8"
					disabled={pending}
					onClick={async () => {
						setPending(true);
						setError(undefined);
						try {
							const staff =
								await review.client.staff.createImportProfile.mutate({
									name,
									title: title || undefined,
								});
							review.decideMany(
								unlinked.map((other) => other.id),
								{ counterpartyId: staff.id },
							);
						} catch (cause) {
							setError(
								errorText(cause, "The staff profile could not be created."),
							);
						} finally {
							setPending(false);
						}
					}}
				>
					{pending
						? "Adding…"
						: unlinked.length > 1
							? `Add staff (${unlinked.length} rows)`
							: "Add staff"}
				</Button>
			)}
			{error && (
				<p role="alert" className="basis-full text-destructive text-xs">
					{error}
				</p>
			)}
		</div>
	);
}
