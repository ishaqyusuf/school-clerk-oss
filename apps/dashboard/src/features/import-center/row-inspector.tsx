"use client";

import {
	AssistantClassroomPicker,
	AssistantExistingEnrollment,
} from "@/components/assistant/assistant-classroom-picker";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@school-clerk/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@school-clerk/ui/dropdown-menu";
import { Input } from "@school-clerk/ui/input";
import { useQuery } from "@tanstack/react-query";
import { Merge, MoreHorizontal } from "lucide-react";
import {
	cloneElement,
	useEffect,
	useId,
	useState,
	type ReactElement,
} from "react";
import {
	type ImportDraft,
	type ImportRow,
	type ImportTerm,
	type Verification,
	payableLabel,
	termLabel,
} from "./model";
import { MergeStudents } from "./merge-students";
import { SplitRow } from "./split-row";
import type { ImportReview } from "./use-import-review";
import { CheckField, ChoiceSelect } from "./choice-select";

type Candidate = Verification["counterparties"][number];

function Field({
	label,
	children,
}: { label: string; children: ReactElement<{ id?: string }> }) {
	const id = useId();
	return (
		<label htmlFor={id} className="grid gap-1 text-sm">
			<span className="font-medium">{label}</span>
			{cloneElement(children, { id })}
		</label>
	);
}

function TermSelect({
	current,
	terms,
	onChange,
	label,
}: {
	current?: string | null;
	terms: ImportTerm[];
	onChange: (id: string) => void;
	label: string;
}) {
	return (
		<Field label={label}>
			<ChoiceSelect
				value={current}
				onValueChange={onChange}
				placeholder="Choose an academic term"
				options={terms.map((term) => ({
					value: term.id,
					label: `${termLabel(term)}${term.draft ? " (draft)" : ""}`,
				}))}
			/>
		</Field>
	);
}

function ProfileOptions({
	candidates,
	directory,
	selected,
	onSelect,
	onCreate,
	canCreate,
	onMerge,
}: {
	candidates: Candidate[];
	directory: Candidate[];
	selected?: string | null;
	onSelect: (id: string) => void;
	onCreate: () => void;
	canCreate: boolean;
	/** Present only for students when the user may merge records. */
	onMerge?: (id: string) => void;
}) {
	const [search, setSearch] = useState("");
	const query = search.trim().toLocaleLowerCase();
	const choices = query
		? directory
				.filter((candidate) =>
					candidate.name.toLocaleLowerCase().includes(query),
				)
				.slice(0, 12)
		: candidates;
	const selectedCandidate = directory.find(
		(candidate) => candidate.id === selected,
	);
	return (
		<section className="grid min-w-0 gap-2" aria-label="Matching profiles">
			<h4 className="font-medium text-sm">Matching profiles</h4>
			{selectedCandidate && (
				<p className="text-sm">
					Selected{" "}
					<span className="font-medium" dir="auto">
						{selectedCandidate.name}
					</span>{" "}
					· {selectedCandidate.detail}
				</p>
			)}
			<Input
				aria-label="Search school directory"
				placeholder="Search school directory"
				value={search}
				onChange={(event) => setSearch(event.target.value)}
			/>
			<div className="flex snap-x gap-2 overflow-x-auto pb-2 lg:grid lg:grid-cols-1">
				{choices.map((candidate) => (
					<div
						key={candidate.id}
						className="relative w-48 shrink-0 snap-start lg:w-full"
					>
						<Button
							type="button"
							variant={selected === candidate.id ? "secondary" : "outline"}
							className={`h-auto w-full justify-start p-2 text-left whitespace-normal${onMerge ? " pr-9" : ""}`}
							aria-pressed={selected === candidate.id}
							onClick={() => onSelect(candidate.id)}
						>
							<span className="min-w-0">
								<span className="block font-semibold" dir="auto">
									{candidate.name}
								</span>
								<span className="block text-muted-foreground text-xs">
									{candidate.detail} · {candidate.id.slice(-6)}
								</span>
							</span>
						</Button>
						{onMerge && (
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<Button
										type="button"
										variant="ghost"
										size="icon"
										className="absolute top-1 right-1 size-7"
										aria-label={`More actions for ${candidate.name}`}
									>
										<MoreHorizontal className="size-4" />
									</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end">
									<DropdownMenuItem onSelect={() => onMerge(candidate.id)}>
										<Merge className="size-4" />
										Merge duplicates…
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						)}
					</div>
				))}
				{!choices.length && (
					<p className="text-muted-foreground text-sm">No matching profiles.</p>
				)}
			</div>
			{canCreate && (
				<Button
					type="button"
					variant="outline"
					className="w-fit"
					onClick={onCreate}
				>
					{candidates.length
						? "Different person · create a profile"
						: "Create a profile"}
				</Button>
			)}
		</section>
	);
}

function CreateProfile({
	row,
	review,
	hasExactMatch,
	onCreated,
}: {
	row: ImportRow;
	review: ImportReview;
	hasExactMatch: boolean;
	onCreated: (id: string) => void;
}) {
	const staff = row.category === "Staff" || row.category === "Salaries";
	const [name, setName] = useState(
		staff ? row.name : row.name.trim().split(/\s+/)[0] || "",
	);
	const [surname, setSurname] = useState(
		staff ? "" : row.name.trim().split(/\s+/).slice(1).join(" "),
	);
	const [dob, setDob] = useState("");
	const [gender, setGender] = useState<"Male" | "Female" | "">("");
	const [classroom, setClassroom] = useState<string>();
	const [admission, setAdmission] = useState<
		"UNCLASSIFIED" | "NEW_ADMISSION" | "RETURNING"
	>(row.type === "ENTRANCE_FORM" ? "NEW_ADMISSION" : "UNCLASSIFIED");
	const [confirmed, setConfirmed] = useState(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string>();
	const auth = useAuth();
	const { sessionId, termId } = auth.profile ?? {};

	async function create() {
		if (pending) return;
		setPending(true);
		setError(undefined);
		try {
			if (staff) {
				const staff = await review.client.staff.createImportProfile.mutate({
					name,
				});
				onCreated(staff.id);
			} else if (gender && classroom && sessionId && termId) {
				const student = await review.client.students.createStudent.mutate({
					name,
					surname,
					gender,
					dob: dob ? new Date(`${dob}T12:00:00Z`) : null,
					confirmedNamesake: hasExactMatch && confirmed,
					classRoomId: classroom,
					admissionType: admission,
					termForms: [{ schoolSessionId: sessionId, sessionTermId: termId }],
				});
				onCreated(student.id);
			}
		} catch (error) {
			setError(
				error instanceof Error
					? error.message
					: "The profile could not be created.",
			);
		} finally {
			setPending(false);
		}
	}

	return (
		<section
			aria-label="Create profile"
			className="grid min-w-0 gap-2 rounded-md border p-3"
		>
			<h4 className="font-semibold text-sm">
				{staff ? "Create staff profile" : "Create student and enroll"}
			</h4>
			<Field label={staff ? "Staff name" : "Given name"}>
				<Input value={name} onChange={(event) => setName(event.target.value)} />
			</Field>
			{!staff && (
				<>
					<Field label="Surname">
						<Input
							value={surname}
							onChange={(event) => setSurname(event.target.value)}
						/>
					</Field>
					<Field label="Gender">
						<ChoiceSelect
							value={gender}
							onValueChange={(value) => setGender(value as typeof gender)}
							placeholder="Choose gender"
							options={[
								{ value: "Male", label: "Male" },
								{ value: "Female", label: "Female" },
							]}
						/>
					</Field>
					{hasExactMatch && (
						<Field label="Date of birth for the new student">
							<Input
								type="date"
								value={dob}
								onChange={(event) => setDob(event.target.value)}
							/>
						</Field>
					)}
					<AssistantClassroomPicker value={classroom} onSelect={setClassroom} />
					<Field label="Admission classification">
						<ChoiceSelect
							value={admission}
							onValueChange={(value) => setAdmission(value as typeof admission)}
							placeholder="Admission classification"
							options={[
								{ value: "UNCLASSIFIED", label: "Unclassified" },
								{ value: "NEW_ADMISSION", label: "New admission" },
								{ value: "RETURNING", label: "Returning" },
							]}
						/>
					</Field>
				</>
			)}
			{hasExactMatch && (
				<CheckField
					checked={confirmed}
					onCheckedChange={(value) => setConfirmed(value)}
				>
					I verified this is a different person.
				</CheckField>
			)}
			{error && (
				<p role="alert" className="text-destructive text-sm">
					{error}
				</p>
			)}
			<Button
				type="button"
				className="w-fit"
				disabled={
					pending ||
					!name.trim() ||
					(!staff &&
						(!surname.trim() ||
							!gender ||
							!classroom ||
							!sessionId ||
							!termId)) ||
					(hasExactMatch && (!confirmed || (!staff && !dob)))
				}
				onClick={() => void create()}
			>
				{pending
					? "Creating…"
					: staff
						? "Create staff profile"
						: "Create and enroll student"}
			</Button>
		</section>
	);
}

const automaticItem = "__automatic";

const financeTypes = {
	SCHOOL_FEE: "School fee",
	ENTRANCE_FORM: "Admission form",
	BOOK: "Books",
	UNIFORM: "Uniform",
	WAGE: "Salary",
} as const;

function MapFinanceRow({
	row,
	onMap,
}: { row: ImportRow; onMap: (row: ImportRow) => void }) {
	const [name, setName] = useState(
		row.category === "Unmapped rows" ? "" : row.name,
	);
	const [amount, setAmount] = useState(
		row.amount === null ? "" : String(row.amount),
	);
	const [type, setType] = useState<ImportRow["type"]>(row.type);
	const [status, setStatus] = useState(
		row.statusNeedsReview || row.category === "Unmapped rows"
			? ""
			: row.payable
				? "payable"
				: "paid",
	);
	const parsed = Number(amount);
	return (
		<section
			aria-label="Map financial record"
			className="grid gap-2 rounded-md border p-3"
		>
			<h4 className="font-medium text-sm">Map this financial record</h4>
			<Field label="Payment type">
				<ChoiceSelect
					value={type}
					onValueChange={(value) => {
						setType(value as ImportRow["type"]);
						setStatus("");
					}}
					placeholder="Choose a type"
					options={Object.entries(financeTypes).map(([key, label]) => ({
						value: key,
						label,
					}))}
				/>
			</Field>
			<Field label={type === "WAGE" ? "Staff name" : "Student name"}>
				<Input value={name} onChange={(event) => setName(event.target.value)} />
			</Field>
			<Field label="Amount in naira">
				<Input
					type="number"
					min="0.01"
					max="999999999999.99"
					step="0.01"
					value={amount}
					onChange={(event) => setAmount(event.target.value)}
				/>
			</Field>
			<Field label="Payment status">
				<ChoiceSelect
					value={status}
					onValueChange={setStatus}
					placeholder="Confirm status"
					options={[
						{ value: "paid", label: "Paid" },
						...(type === "WAGE"
							? [{ value: "payable", label: "Payable" }]
							: []),
					]}
				/>
			</Field>
			<Button
				type="button"
				disabled={
					!type ||
					!status ||
					!name.trim() ||
					!Number.isFinite(parsed) ||
					parsed <= 0 ||
					parsed >= 1e12 ||
					Math.abs(parsed * 100 - Math.round(parsed * 100)) > 1e-4
				}
				onClick={() => {
					if (type)
						onMap({
							...row,
							category: type === "WAGE" ? "Salaries" : "Student payments",
							type,
							name: name.trim(),
							amount: parsed,
							payable: status === "payable",
							statusNeedsReview: false,
						});
				}}
			>
				Confirm mapping
			</Button>
		</section>
	);
}

export function RowInspector({
	row,
	draft,
	review,
	onClose,
	onDependency,
	onImport,
}: {
	row: ImportRow;
	draft: ImportDraft;
	review: ImportReview;
	onClose: () => void;
	onDependency: (id: string) => void;
	onImport: () => void;
}) {
	const heading = useId();
	const auth = useAuth();
	const [create, setCreate] = useState(false);
	const [enroll, setEnroll] = useState(false);
	const [showSource, setShowSource] = useState(false);
	const [confirmUndo, setConfirmUndo] = useState(false);
	const [undoPending, setUndoPending] = useState(false);
	const [undoError, setUndoError] = useState<string>();
	const [undoExpired, setUndoExpired] = useState(false);
	const decision = draft.decisions[row.id];
	const verified = review.verified?.get(row.lineNumber);
	const terms = review.context?.terms ?? [];
	const scope = review.plan.scopes.get(row.id);
	const now = review.context?.currentTermId;
	const lifecycle = review.rowState(row);
	const isProfile = row.category === "Students" || row.category === "Staff";
	const isFinance =
		row.category === "Student payments" || row.category === "Salaries";
	const isStudent =
		row.category === "Students" || row.category === "Student payments";
	const admin = auth.role?.toLowerCase() === "admin";
	const canMerge = ["admin", "registrar"].includes(
		auth.role?.toLowerCase() ?? "",
	);
	const [mergeId, setMergeId] = useState<string>();
	const editable =
		lifecycle.status !== "Imported" &&
		lifecycle.status !== "Importing" &&
		lifecycle.status !== "Skipped";
	const profileMatch = useQuery({
		queryKey: ["import-profile", draft.id, row.id, now],
		enabled: isProfile && editable && Boolean(now && row.name),
		queryFn: ({ signal }) => {
			if (!now) throw new Error("Select an active term before matching.");
			return review.client.finance.verifyPaymentImport.mutate(
				{
					mode: isStudent ? "STUDENT" : "STAFF",
					termId: now,
					rows: [
						{
							lineNumber: row.lineNumber,
							counterpartyName: row.name,
							paymentType: isStudent ? "SCHOOL_FEE" : "WAGE",
							amount: 1,
							skip: true,
						},
					],
				},
				{ signal },
			);
		},
	});
	const directory =
		verified?.data.counterparties ?? profileMatch.data?.counterparties ?? [];
	const candidates =
		verified?.row.candidates ?? profileMatch.data?.rows[0]?.candidates ?? [];
	const selected = verified?.row.counterpartyId ?? decision?.counterpartyId;
	const person = directory.find((candidate) => candidate.id === selected);
	const financeAccount = verified?.row.streamId;
	// Rows of the same kind that still have no finance account, so one choice
	// can cover a whole sheet instead of being repeated row by row.
	const sameKindWithoutAccount = financeAccount
		? draft.rows.filter(
				(other) =>
					other.id !== row.id &&
					other.category === row.category &&
					other.type === row.type &&
					!draft.decisions[other.id]?.skipped &&
					!draft.decisions[other.id]?.streamId &&
					!review.receipts.has(other.id) &&
					review.verified?.get(other.lineNumber)?.row.streamId == null,
			)
		: [];
	const date = decision?.date ?? row.date ?? "";
	const recordedDate = row.recordedDate;
	const dependency = draft.rows.find((source) => source.id === row.dependency);
	const receipt = review.receipts.get(row.id);
	const undo = receipt?.undo;
	const undoUntil = undo?.expires;
	useEffect(() => {
		setUndoExpired(!undoUntil || undoUntil <= Date.now());
		if (!undoUntil || undoUntil <= Date.now()) return;
		const timer = setTimeout(
			() => setUndoExpired(true),
			undoUntil - Date.now(),
		);
		return () => clearTimeout(timer);
	}, [undoUntil]);
	const duplicate =
		verified?.row.duplicate ||
		Boolean(
			row.bankReference &&
				(review.plan.referenceCounts.get(row.bankReference) ?? 0) > 1,
		);
	const dateId = `${row.id}-date`;

	function selectProfile(id: string) {
		if (isProfile) review.decide(row.id, { profileCreated: id });
		else review.decide(row.id, { counterpartyId: id, itemId: undefined });
		setEnroll(false);
		setCreate(false);
		review.retry();
	}

	return (
		<section className="grid min-w-0 gap-4 p-4" aria-labelledby={heading}>
			<header className="flex min-w-0 items-start justify-between gap-2">
				<div className="min-w-0">
					<h3
						id={heading}
						className="break-words font-semibold text-base"
						dir="auto"
					>
						{row.name || "Unnamed record"}
					</h3>
					<p className="break-words text-muted-foreground text-xs">
						{row.source.sheet} · Row {row.source.line}
					</p>
				</div>
				<Button type="button" variant="ghost" size="sm" onClick={onClose}>
					Close
				</Button>
			</header>
			{lifecycle.reason && (
				<p className="rounded-md bg-muted p-2 text-sm">{lifecycle.reason}</p>
			)}
			{dependency && lifecycle.status === "Waiting on another row" && (
				<Button
					type="button"
					variant="outline"
					onClick={() => onDependency(dependency.id)}
				>
					Review linked profile
				</Button>
			)}
			{editable &&
				!receipt &&
				(row.category === "Unmapped rows" ||
					(isFinance &&
						(!row.type ||
							!row.name ||
							row.amount === null ||
							row.statusNeedsReview))) && (
					<MapFinanceRow row={row} onMap={review.mapRow} />
				)}
			{editable &&
				!receipt &&
				row.amount !== null &&
				(row.category === "Unmapped rows" ||
					row.category === "Student payments") && (
					<SplitRow
						row={row}
						onSplit={(parts, type) => {
							review.splitRow(row, parts, type);
							onClose();
						}}
					/>
				)}
			{isFinance && (
				<div className="grid grid-cols-2 gap-2 text-sm">
					<Field label="Transaction date">
						<Input
							key={dateId + date}
							type="date"
							defaultValue={date}
							disabled={!editable || Boolean(receipt)}
							onBlur={(event) => {
								if (event.target.value !== date)
									review.decide(row.id, {
										date: event.target.value,
										dateFromRecorded: false,
									});
							}}
						/>
					</Field>
					<div>
						<p className="font-medium">Date recorded</p>
						<p>{row.recordedDate ?? "Unavailable"}</p>
					</div>
					{decision?.dateFromRecorded && (
						<span className="col-span-2 text-muted-foreground">
							From recorded date
						</span>
					)}
					{!date && recordedDate && editable && !row.payable && (
						<Button
							className="col-span-2 justify-self-start"
							size="sm"
							variant="outline"
							onClick={() =>
								review.decide(row.id, {
									date: recordedDate,
									dateFromRecorded: true,
								})
							}
						>
							Use recorded date ({recordedDate})
						</Button>
					)}
				</div>
			)}
			{row.category === "Salaries" && (
				<p className="text-sm font-medium">{payableLabel(row)}</p>
			)}
			{isFinance && editable && !receipt && (
				<>
					<TermSelect
						label={isStudent ? "Collected in term" : "Payroll term"}
						terms={terms}
						current={scope?.collection}
						onChange={(collectionTermId) =>
							review.decide(row.id, {
								collectionTermId,
								streamId: undefined,
								itemId: undefined,
							})
						}
					/>
					{isStudent && (
						<TermSelect
							label="Fee for term"
							terms={terms}
							current={scope?.fee}
							onChange={(feeTermId) =>
								review.decide(row.id, {
									feeTermId,
									streamId: undefined,
									itemId: undefined,
								})
							}
						/>
					)}
				</>
			)}
			{scope?.collection && scope.fee && scope.collection !== scope.fee && (
				<span className="w-fit rounded bg-muted px-2 py-1 font-medium text-xs">
					Cross-term fee
				</span>
			)}
			{editable && !receipt && (verified || profileMatch.data) && (
				<ProfileOptions
					candidates={candidates}
					directory={directory}
					selected={selected}
					onSelect={selectProfile}
					canCreate={Boolean(
						admin && (!isStudent || (now && (isProfile || scope?.fee === now))),
					)}
					onCreate={() => setCreate((value) => !value)}
					onMerge={isStudent && canMerge ? setMergeId : undefined}
				/>
			)}
			{mergeId && (
				<MergeStudents
					studentId={mergeId}
					open={Boolean(mergeId)}
					onOpenChange={(open) => {
						if (!open) setMergeId(undefined);
					}}
					onMerged={(primaryId, mergedIds) =>
						review.remapPerson(mergedIds, primaryId)
					}
				/>
			)}
			{isProfile && profileMatch.isError && (
				<Button
					type="button"
					variant="outline"
					onClick={() => void profileMatch.refetch()}
				>
					Retry matching profiles
				</Button>
			)}
			{editable && !receipt && create && (
				<CreateProfile
					row={row}
					review={review}
					hasExactMatch={candidates.some(
						(candidate) => candidate.score === 100,
					)}
					onCreated={selectProfile}
				/>
			)}
			{editable &&
				!receipt &&
				admin &&
				row.category === "Student payments" &&
				person &&
				!person.studentTermFormId &&
				scope?.fee === now && (
					<>
						<Button
							type="button"
							variant="outline"
							onClick={() => setEnroll((value) => !value)}
						>
							Enroll selected student
						</Button>
						{enroll && (
							<AssistantExistingEnrollment
								studentId={person.id}
								firstAdmission={row.type === "ENTRANCE_FORM"}
								onEnrolled={() => {
									setEnroll(false);
									review.retry();
								}}
							/>
						)}
					</>
				)}
			{verified && editable && !receipt && (
				<>
					<Field label="Finance account">
						<ChoiceSelect
							value={financeAccount}
							onValueChange={(value) =>
								review.decide(row.id, { streamId: value, itemId: undefined })
							}
							placeholder="Choose an account"
							options={verified.data.streams
								.filter(
									(stream) =>
										stream.accountType === (isStudent ? "CREDIT" : "DEBIT"),
								)
								.map((stream) => ({ value: stream.id, label: stream.name }))}
						/>
					</Field>
					{financeAccount && sameKindWithoutAccount.length > 0 && (
						<Button
							type="button"
							variant="outline"
							size="sm"
							className="justify-self-start"
							onClick={() =>
								review.decideMany(
									sameKindWithoutAccount.map((other) => other.id),
									{ streamId: financeAccount, itemId: undefined },
								)
							}
						>
							Use this account for {sameKindWithoutAccount.length} similar{" "}
							{sameKindWithoutAccount.length === 1 ? "row" : "rows"}
						</Button>
					)}
					{financeAccount && (
						<Field label="Finance item">
							<ChoiceSelect
								value={verified.row.itemId ?? automaticItem}
								onValueChange={(value) =>
									review.decide(row.id, {
										itemId: value === automaticItem ? null : value,
									})
								}
								placeholder="Automatic"
								options={[
									{ value: automaticItem, label: "Automatic" },
									...verified.data.items
										.filter((item) => item.streamId === financeAccount)
										.map((item) => ({ value: item.id, label: item.name })),
								]}
							/>
						</Field>
					)}
				</>
			)}
			{editable &&
				!receipt &&
				(duplicate || /imported locally/i.test(row.statusHint)) && (
					<div className="grid gap-2 rounded-md border p-2 text-sm">
						{row.bankReference && (
							<p className="break-words">
								Bank reference <strong>{row.bankReference}</strong>
							</p>
						)}
						{/imported locally/i.test(row.statusHint) && (
							<CheckField
								checked={Boolean(decision?.priorPostingReviewed)}
								onCheckedChange={(value) =>
									review.decide(row.id, {
										priorPostingReviewed: value,
									})
								}
							>
								I checked the posting in the destination ledger.
							</CheckField>
						)}
						{duplicate && (
							<CheckField
								checked={Boolean(decision?.allowDuplicate)}
								onCheckedChange={(value) =>
									review.decide(row.id, {
										allowDuplicate: value,
									})
								}
							>
								I verified this is a separate payment.
							</CheckField>
						)}
					</div>
				)}
			<section className="border-t pt-2">
				<Button
					type="button"
					variant="ghost"
					size="sm"
					aria-expanded={showSource}
					onClick={() => setShowSource((value) => !value)}
				>
					Original row
				</Button>
				{showSource && (
					<dl className="mt-2 grid gap-2 text-xs">
						{row.source.fields.map(([key, value, column]) => (
							<div className="min-w-0" key={column ?? key}>
								<dt className="text-muted-foreground">{key}</dt>
								<dd className="break-words" dir="auto">
									{value}
								</dd>
							</div>
						))}
					</dl>
				)}
			</section>
			<div className="flex flex-wrap gap-2">
				{lifecycle.status === "Ready" && (
					<Button type="button" onClick={onImport}>
						Import row
					</Button>
				)}
				{receipt?.failed && (
					<Button
						type="button"
						variant="outline"
						onClick={() => void review.retryJob(receipt.jobId)}
					>
						Retry failed rows
					</Button>
				)}
				{editable && !receipt && (
					<Button
						type="button"
						variant={
							lifecycle.status === "Possible duplicate" ? "default" : "outline"
						}
						onClick={() => review.decide(row.id, { skipped: true })}
					>
						{lifecycle.status === "Possible duplicate"
							? "Skip duplicate"
							: "Skip row"}
					</Button>
				)}
				{lifecycle.status === "Skipped" && !receipt && (
					<Button
						type="button"
						variant="outline"
						onClick={() => review.decide(row.id, { skipped: false })}
					>
						Restore row
					</Button>
				)}
				{receipt?.undo && !undoExpired && !confirmUndo && (
					<Button
						type="button"
						variant="outline"
						onClick={() => setConfirmUndo(true)}
					>
						Undo import
					</Button>
				)}
			</div>
			{receipt && undo && !undoExpired && confirmUndo && (
				<div className="grid gap-2 rounded-md border p-2 text-sm">
					<p>
						{row.payable
							? "Cancel this salary payable?"
							: "Reverse this imported payment? The ledger will retain the reversal."}
					</p>
					{undoError && (
						<p role="alert" className="text-destructive">
							{undoError}
						</p>
					)}
					<div className="flex flex-wrap gap-2">
						<Button
							type="button"
							variant="outline"
							disabled={undoPending}
							onClick={() => setConfirmUndo(false)}
						>
							Keep import
						</Button>
						<Button
							type="button"
							variant="destructive"
							disabled={undoPending}
							onClick={async () => {
								setUndoPending(true);
								setUndoError(undefined);
								try {
									await review.undo(receipt.jobId, undo.id);
									setConfirmUndo(false);
								} catch (error) {
									setUndoError(
										error instanceof Error
											? error.message
											: "The import could not be undone.",
									);
								} finally {
									setUndoPending(false);
								}
							}}
						>
							Confirm undo
						</Button>
					</div>
				</div>
			)}
		</section>
	);
}
