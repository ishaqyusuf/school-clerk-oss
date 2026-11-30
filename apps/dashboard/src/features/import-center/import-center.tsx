"use client";

import { useAuth } from "@/hooks/use-auth";
import { useTRPC, useTRPCClient } from "@/trpc/client";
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
	DrawerTitle,
} from "@school-clerk/ui/drawer";
import { useMediaQuery } from "@school-clerk/ui/hooks/use-media-query";
import { FileSpreadsheet, Upload } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	draftHref,
	discardImportDraft,
	importDraftKey,
	legacyImportDraftKey,
	prepareImportDraft,
	readImportDraft,
	saveImportDraft,
	savedTime,
} from "./draft";
import {
	IMPORT_CENTER_PATH,
	IMPORT_FILE_ACCEPT,
	type Category,
	type ImportDraft,
	type ImportRow,
	type ReviewStatus,
	payableLabel,
	termLabel,
} from "./model";
import { CheckField } from "./choice-select";
import { AccountNeeds, StaffMatch, StudentMatch } from "./quick-actions";
import { Reconciliation } from "./reconciliation";
import { RowInspector } from "./row-inspector";
import { type ImportReview, useImportReview } from "./use-import-review";

const categories: Category[] = [
	"Student payments",
	"Salaries",
	"Students",
	"Staff",
	"Unmapped rows",
];
const statuses: ReviewStatus[] = [
	"Ready",
	"Needs decision",
	"Waiting on another row",
	"Possible duplicate",
	"Importing",
	"Imported",
	"Skipped",
];
const ngn = new Intl.NumberFormat("en-NG", {
	style: "currency",
	currency: "NGN",
	maximumFractionDigits: 2,
});
const title = (row: ImportRow) => row.name || "Unnamed record";

export function ImportCenter() {
	const auth = useAuth();
	const signedIn = auth.profile?.auth?.userId === auth.id;
	const key = signedIn ? importDraftKey(auth.profile?.schoolId, auth.id) : null;
	const legacyKey = signedIn
		? legacyImportDraftKey(auth.profile?.schoolId, auth.id, auth.sessionId)
		: null;
	return key ? (
		<ScopedImportCenter key={key} storageKey={key} legacyKey={legacyKey} />
	) : (
		<p className="text-muted-foreground text-sm">
			Loading your school workspace…
		</p>
	);
}

function ScopedImportCenter({
	storageKey,
	legacyKey,
}: {
	storageKey: string;
	legacyKey: string | null;
}) {
	const router = useRouter();
	const params = useSearchParams();
	const requested = params.get("draft");
	const [draft, setDraft] = useState<ImportDraft | null | undefined>();
	const [saving, setSaving] = useState(false);
	const [useAi, setUseAi] = useState(false);
	const [showUpload, setShowUpload] = useState(false);
	const [error, setError] = useState<string>();
	const input = useRef<HTMLInputElement>(null);
	const current = useRef<ImportDraft | null>(null);
	const mounted = useRef(true);
	const uploadLock = useRef(false);
	const trpc = useTRPC();
	const client = useTRPCClient();
	// The account copy lets a review continue on another device.
	const remote = useQuery(
		trpc.finance.getImportDraft.queryOptions(undefined, {
			staleTime: Number.POSITIVE_INFINITY,
			refetchOnWindowFocus: false,
			retry: 1,
		}),
	);
	const [sync, setSync] = useState<SyncState>("device");
	const pushTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
		undefined,
	);
	const pending = useRef<ImportDraft | null>(null);
	const sendNow = useCallback(() => {
		clearTimeout(pushTimer.current);
		const next = pending.current;
		pending.current = null;
		if (!next) return;
		void client.finance.saveImportDraft
			.mutate({
				id: next.id,
				name: next.name,
				payload: next as unknown as Record<string, unknown>,
			})
			.then(() => {
				if (mounted.current && !pending.current) setSync("account");
			})
			.catch(() => {
				if (mounted.current) setSync("error");
			});
	}, [client]);
	const push = useCallback(
		(next: ImportDraft, delay = 1_500) => {
			pending.current = next;
			setSync("saving");
			clearTimeout(pushTimer.current);
			pushTimer.current = setTimeout(sendNow, delay);
		},
		[sendNow],
	);
	useEffect(() => {
		mounted.current = true;
		const flush = () => sendNow();
		window.addEventListener("pagehide", flush);
		return () => {
			mounted.current = false;
			window.removeEventListener("pagehide", flush);
			flush();
		};
	}, [sendNow]);
	useEffect(() => {
		if (remote.isPending) return;
		try {
			const local = readImportDraft(storageKey, legacyKey);
			const server = (remote.data?.payload ?? null) as ImportDraft | null;
			const found = savedTime(server) > savedTime(local) ? server : local;
			if (found && found === server)
				saveImportDraft(storageKey, server, { keepSavedAt: true });
			if (found && remote.isSuccess) {
				if (savedTime(found) > savedTime(server)) push(found, 0);
				else setSync("account");
			}
			current.current = !requested || found?.id === requested ? found : null;
			setDraft(current.current);
			if (current.current && !requested)
				router.replace(draftHref(current.current));
		} catch {
			setError("This browser could not open the saved draft.");
			setDraft(null);
		}
	}, [
		remote.isPending,
		remote.isSuccess,
		remote.data,
		storageKey,
		legacyKey,
		requested,
		router,
		push,
	]);

	const update = useCallback(
		(action: (draft: ImportDraft) => ImportDraft) => {
			if (!mounted.current || !current.current) return;
			const changed = action(current.current);
			if (changed === current.current) return;
			const next = { ...changed, savedAt: new Date().toISOString() };
			current.current = next;
			try {
				saveImportDraft(storageKey, next, { keepSavedAt: true });
			} catch {
				setError(
					"This browser could not save the draft. Keep this page open while you review it.",
				);
			}
			push(next);
			setDraft(next);
		},
		[storageKey, push],
	);

	async function upload(file: File) {
		if (uploadLock.current) return;
		uploadLock.current = true;
		setSaving(true);
		setError(undefined);
		try {
			const prepared = await prepareImportDraft(file, "Import", useAi);
			if (!mounted.current) return;
			const next = { ...prepared, savedAt: new Date().toISOString() };
			saveImportDraft(storageKey, next, { keepSavedAt: true });
			push(next, 0);
			current.current = next;
			setDraft(next);
			setShowUpload(false);
			router.replace(draftHref(next));
		} catch (error) {
			if (mounted.current)
				setError(
					error instanceof Error
						? error.message
						: "The import draft could not be created.",
				);
		} finally {
			uploadLock.current = false;
			setSaving(false);
			if (input.current) input.current.value = "";
		}
	}
	return (
		<div className="min-w-0 space-y-4 pb-6">
			<header className="flex flex-wrap items-end justify-between gap-3">
				<div>
					<h1 className="font-semibold text-2xl">Import center</h1>
					<p className="text-muted-foreground text-sm">
						Review records and confirm what goes into your school ledger.
					</p>
				</div>
				{draft && (
					<Button
						type="button"
						size="sm"
						variant="outline"
						onClick={() => setShowUpload((value) => !value)}
					>
						<Upload className="size-4" />
						{showUpload ? "Back to draft" : "Import another file"}
					</Button>
				)}
			</header>
			{error && (
				<p
					role="alert"
					className="rounded-md border border-destructive/40 p-3 text-destructive text-sm"
				>
					{error}
				</p>
			)}
			{draft === undefined && (
				<p className="text-muted-foreground text-sm">Loading import draft…</p>
			)}
			{draft === null && requested && (
				<p className="text-muted-foreground text-sm">
					This draft is no longer saved on this device. Choose the source file
					to start a new draft.
				</p>
			)}
			{(draft === null || showUpload) && (
				<section
					aria-label="Import files"
					className="grid justify-items-center gap-3 rounded-xl border border-dashed p-6 text-center sm:p-10"
					onDragOver={(event) => event.preventDefault()}
					onDrop={(event) => {
						event.preventDefault();
						const file = event.dataTransfer.files[0];
						if (file) void upload(file);
					}}
				>
					<FileSpreadsheet
						aria-hidden="true"
						className="size-8 text-muted-foreground"
					/>
					<h2 className="font-semibold">Drop a CSV or Excel workbook</h2>
					<p className="text-muted-foreground text-sm">
						Up to 2 MB and 1,000 records.
					</p>
					{draft && (
						<p className="text-muted-foreground text-sm">
							A new upload replaces your saved draft.
						</p>
					)}
					<CheckField
						checked={useAi}
						onCheckedChange={(value) => setUseAi(value)}
					>
						Use AI to suggest columns from unfamiliar headers
					</CheckField>
					<input
						ref={input}
						type="file"
						aria-label="Choose CSV or Excel file"
						accept={IMPORT_FILE_ACCEPT}
						className="sr-only"
						onChange={(event) => {
							const file = event.target.files?.[0];
							if (file) void upload(file);
						}}
					/>
					<Button
						type="button"
						disabled={saving}
						onClick={() => input.current?.click()}
					>
						{saving ? "Preparing draft…" : "Choose file"}
					</Button>
				</section>
			)}
			{draft && !showUpload && (
				<ImportTable
					key={draft.id}
					draft={draft}
					update={update}
					sync={sync}
					onDiscard={() => {
						const id = current.current?.id;
						clearTimeout(pushTimer.current);
						pending.current = null;
						if (id)
							void client.finance.discardImportDraft
								.mutate({ id })
								.catch(() => undefined);
						discardImportDraft(storageKey);
						current.current = null;
						setDraft(null);
						router.replace(IMPORT_CENTER_PATH);
					}}
				/>
			)}
		</div>
	);
}

type SyncState = "device" | "saving" | "account" | "error";
const syncText: Record<SyncState, string> = {
	device: "Saved on this device",
	saving: "Saving to your account…",
	account: "Saved to your account",
	error: "Saved on this device only",
};

function ImportTable({
	draft,
	update,
	onDiscard,
	sync,
}: {
	draft: ImportDraft;
	update: (action: (draft: ImportDraft) => ImportDraft) => void;
	onDiscard: () => void;
	sync: SyncState;
}) {
	const review = useImportReview(draft, update);
	const desktop = useMediaQuery("(min-width: 1024px)");
	const [category, setCategory] = useState<Category | "All records">(
		draft.view?.category ?? "All records",
	);
	const [filter, setFilter] = useState<ReviewStatus | "All" | "Selected">(
		(draft.view?.filter as ReviewStatus | "All" | "Selected") ?? "All",
	);
	const [selection, select] = useState<Set<string>>(
		() => new Set(draft.selection ?? []),
	);
	const [confirmDiscard, setConfirmDiscard] = useState(false);
	// Keep the selection and view in the saved draft so a review can resume.
	const savedState = JSON.stringify([[...selection], category, filter]);
	useEffect(() => {
		const [ids, nextCategory, nextFilter] = JSON.parse(savedState) as [
			string[],
			Category | "All records",
			string,
		];
		update((previous) =>
			JSON.stringify([
				previous.selection ?? [],
				previous.view?.category ?? "All records",
				previous.view?.filter ?? "All",
			]) === savedState
				? previous
				: {
						...previous,
						selection: ids,
						view: { category: nextCategory, filter: nextFilter },
					},
		);
	}, [savedState, update]);
	const [inspectorId, inspect] = useState<string>();
	const [confirmation, confirm] = useState<string[]>();
	const [announce, setAnnounce] = useState("");
	const trigger = useRef<HTMLElement>(null);
	const inspector = draft.rows.find((row) => row.id === inspectorId);
	const rowStates = new Map(
		draft.rows.map((row) => [row.id, review.rowState(row)]),
	);
	const categoryRows = draft.rows.filter(
		(row) => category === "All records" || row.category === category,
	);
	const visible = categoryRows.filter(
		(row) =>
			filter === "All" ||
			(filter === "Selected"
				? selection.has(row.id)
				: rowStates.get(row.id)?.status === filter),
	);
	const visibleIds = new Set(visible.map((row) => row.id));
	const visibleReady = visible.filter(
		(row) => rowStates.get(row.id)?.status === "Ready",
	);
	const checked = draft.rows.filter((row) => selection.has(row.id));
	const checkedReady = checked.filter(
		(row) => rowStates.get(row.id)?.status === "Ready",
	);
	const hidden = checked.filter((row) => !visibleIds.has(row.id)).length;
	// Only prune once the ledger check has finished, so a resumed draft keeps
	// its selection while terms and verification are still loading.
	const invalidKey = !review.verified
		? ""
		: JSON.stringify(
				checked
					.filter((row) => rowStates.get(row.id)?.status !== "Ready")
					.map((row) => row.id),
			);
	const inConfirmation = draft.rows.filter(
		(row) =>
			confirmation?.includes(row.id) &&
			rowStates.get(row.id)?.status === "Ready",
	);

	useEffect(() => {
		if (!invalidKey || invalidKey === "[]") return;
		const invalid = JSON.parse(invalidKey) as string[];
		select((old) => new Set([...old].filter((id) => !invalid.includes(id))));
		setAnnounce(
			invalid.length === 1
				? `${invalid[0]} was unchecked because it needs review.`
				: `${invalid.length} selected rows were unchecked because they need review.`,
		);
	}, [invalidKey]);

	function closeInspector() {
		inspect(undefined);
		requestAnimationFrame(() => trigger.current?.focus());
	}

	function toggle(id: string, active: boolean) {
		select((old) => {
			const next = new Set(old);
			if (active) next.add(id);
			else next.delete(id);
			return next;
		});
	}

	function showSelected() {
		setCategory("All records");
		setFilter("Selected");
	}

	const details = inspector && (
		<RowInspector
			key={inspector.id}
			row={inspector}
			draft={draft}
			review={review}
			onClose={closeInspector}
			onDependency={inspect}
			onImport={() => {
				inspect(undefined);
				confirm([inspector.id]);
			}}
		/>
	);
	const importDisabled = review.verifying || review.starting;
	return (
		<div className="min-w-0 space-y-3">
			<section
				className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-sm"
				aria-label="Source file"
			>
				<p className="min-w-0 break-all">
					<span className="font-semibold">{draft.name}</span> ·{" "}
					{draft.rows.length} records · Added via {draft.entry}
					{draft.savedAt && (
						<span className="text-muted-foreground">
							{" "}
							· {syncText[sync]}{" "}
							{new Date(draft.savedAt).toLocaleString([], {
								dateStyle: "medium",
								timeStyle: "short",
							})}
						</span>
					)}
				</p>
				{confirmDiscard ? (
					<span className="flex flex-wrap items-center gap-2">
						<span>Discard this draft and its decisions?</span>
						<Button
							size="sm"
							variant="outline"
							onClick={() => setConfirmDiscard(false)}
						>
							Keep draft
						</Button>
						<Button size="sm" variant="destructive" onClick={onDiscard}>
							Discard
						</Button>
					</span>
				) : (
					<Button
						size="sm"
						variant="ghost"
						onClick={() => setConfirmDiscard(true)}
					>
						Discard draft
					</Button>
				)}
				{review.verifying && (
					<output className="text-muted-foreground">
						Checking school records…
					</output>
				)}
			</section>
			{(review.termsError ||
				review.verificationErrors.length > 0 ||
				review.error) && (
				<div
					role="alert"
					className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/40 p-2 text-sm"
				>
					<span>
						{review.error ??
							review.verificationErrors[0] ??
							"Academic terms could not be loaded."}
					</span>
					<Button
						size="sm"
						variant="outline"
						onClick={() => {
							if (review.termsError) void review.reloadTerms();
							review.retry();
						}}
					>
						Check again
					</Button>
				</div>
			)}
			{review.batches.map((batch) => (
				<ImportBatch key={batch.jobId} batch={batch} review={review} />
			))}
			<AccountNeeds draft={draft} review={review} />
			<Reconciliation draft={draft} review={review} />
			<nav
				className="flex gap-1 overflow-x-auto pb-1"
				aria-label="Record categories"
			>
				{(["All records", ...categories] as const).map((label) => (
					<Button
						key={label}
						size="sm"
						className="shrink-0"
						variant={category === label ? "secondary" : "ghost"}
						aria-pressed={category === label}
						onClick={() => setCategory(label)}
					>
						{label}
					</Button>
				))}
			</nav>
			<nav
				className="flex gap-1 overflow-x-auto pb-1"
				aria-label="Review filters"
			>
				{(["All", ...statuses] as const).map((status) => (
					<Button
						key={status}
						size="sm"
						className="shrink-0"
						variant={filter === status ? "secondary" : "outline"}
						aria-pressed={filter === status}
						onClick={() => setFilter(status)}
					>
						{status}{" "}
						<span className="tabular-nums text-muted-foreground">
							{status === "All"
								? categoryRows.length
								: categoryRows.filter(
										(row) => rowStates.get(row.id)?.status === status,
									).length}
						</span>
					</Button>
				))}
			</nav>
			<div
				className={
					desktop && inspector
						? "grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(18rem,23rem)] items-start gap-3"
						: "min-w-0"
				}
			>
				<section
					className="min-w-0 overflow-hidden rounded-lg border bg-background"
					aria-label="Import review table"
				>
					<div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
						<h2 className="font-semibold text-sm">
							{filter === "Selected" ? "Selected records" : category}
						</h2>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							disabled={!visibleReady.length || importDisabled}
							onClick={() =>
								select(
									(previous) =>
										new Set([
											...previous,
											...visibleReady.map((row) => row.id),
										]),
								)
							}
						>
							Select {visibleReady.length} visible ready
						</Button>
					</div>
					{visible.length ? (
						<div className="divide-y">
							{statuses.map((status) => {
								const rows = visible.filter(
									(row) => rowStates.get(row.id)?.status === status,
								);
								if (!rows.length) return null;
								return (
									<section key={status} aria-label={`${status} records`}>
										<h3 className="bg-muted/55 px-3 py-2 font-medium text-xs">
											{status}{" "}
											<span className="text-muted-foreground">
												{rows.length}
											</span>
										</h3>
										<ul className="divide-y" aria-label={status}>
											{rows.map((row) => (
												<li
													key={row.id}
													className="grid min-w-0 grid-cols-[1.25rem_minmax(0,1fr)_auto] items-start gap-2 p-3 md:grid-cols-[1.25rem_minmax(0,1fr)_minmax(5rem,auto)_auto] md:items-center"
												>
													<Checkbox
														className="mt-1 md:mt-0"
														aria-label={`Select ${title(row)}, ${row.id}`}
														checked={selection.has(row.id)}
														disabled={status !== "Ready" || importDisabled}
														onCheckedChange={(value) =>
															toggle(row.id, value === true)
														}
													/>
													<div className="min-w-0">
														<button
															type="button"
															className="max-w-full break-words text-left font-medium text-sm hover:underline"
															aria-label={`Review ${title(row)}, ${row.id}`}
															onClick={(event) => {
																trigger.current = event.currentTarget;
																inspect(row.id);
															}}
														>
															{title(row)}
														</button>
														<p className="break-words text-muted-foreground text-xs">
															{row.category === "Salaries"
																? payableLabel(row)
																: row.category}{" "}
															· {row.source.sheet} row {row.source.line}
														</p>
														{rowStates.get(row.id)?.reason && (
															<p className="mt-1 break-words text-muted-foreground text-xs">
																{rowStates.get(row.id)?.reason}
															</p>
														)}
														<StudentMatch
															row={row}
															draft={draft}
															review={review}
														/>
														<StaffMatch
															row={row}
															draft={draft}
															review={review}
														/>
													</div>
													<div className="text-right">
														<p className="font-medium text-sm tabular-nums">
															{row.amount === null
																? "—"
																: ngn.format(row.amount)}
														</p>
														<p className="text-muted-foreground text-xs">
															{draft.decisions[row.id]?.date ?? row.date ?? ""}
														</p>
													</div>
													<div className="col-span-2 col-start-2 flex flex-wrap gap-1 md:col-span-1 md:col-start-auto md:justify-end">
														{status === "Ready" && (
															<Button
																type="button"
																variant="outline"
																size="sm"
																disabled={importDisabled}
																aria-label={`Import row ${row.id}`}
																onClick={() => confirm([row.id])}
															>
																Import row
															</Button>
														)}
														<Button
															type="button"
															variant="ghost"
															size="sm"
															onClick={(event) => {
																trigger.current = event.currentTarget;
																inspect(row.id);
															}}
														>
															{status === "Ready" || status === "Imported"
																? "Details"
																: "Review row"}
														</Button>
													</div>
												</li>
											))}
										</ul>
									</section>
								);
							})}
						</div>
					) : (
						<p className="px-3 py-10 text-center text-muted-foreground text-sm">
							No records in this view.
						</p>
					)}
				</section>
				{desktop && details && (
					<aside
						aria-label="Source and matches"
						className="sticky top-2 max-h-[calc(100dvh-9rem)] min-w-0 overflow-y-auto rounded-lg border bg-background"
					>
						{details}
					</aside>
				)}
			</div>
			{!desktop && (
				<Drawer
					open={Boolean(inspector)}
					onOpenChange={(open) => {
						if (!open) closeInspector();
					}}
				>
					<DrawerContent className="max-h-[88dvh]">
						<DrawerTitle className="px-4 pt-2">Source and matches</DrawerTitle>
						<DrawerDescription className="sr-only">
							Review the source and resolve a record.
						</DrawerDescription>
						<div className="overflow-y-auto overscroll-contain">{details}</div>
					</DrawerContent>
				</Drawer>
			)}
			<footer
				className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background p-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] shadow-sm"
				aria-label="Selected records"
			>
				<div>
					<p className="font-semibold text-sm">
						{checked.length} selected
						{hidden ? ` · ${hidden} hidden by filter` : ""}
					</p>
					<div className="flex flex-wrap gap-1">
						{checked.length > 0 && (
							<>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									onClick={showSelected}
								>
									Show selected
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									onClick={() => select(new Set())}
								>
									Clear selection
								</Button>
							</>
						)}
					</div>
				</div>
				<Button
					type="button"
					disabled={!checkedReady.length || importDisabled}
					onClick={() => confirm(checkedReady.map((row) => row.id))}
				>
					{review.starting ? "Starting import…" : "Import selected"}
				</Button>
			</footer>
			<output className="block text-muted-foreground text-xs">
				{announce}
			</output>
			<ImportConfirmation
				draft={draft}
				review={review}
				rows={inConfirmation}
				open={Boolean(confirmation)}
				onClose={() => confirm(undefined)}
				onConfirm={() => {
					confirm(undefined);
					select(
						(old) =>
							new Set(
								[...old].filter(
									(id) => !inConfirmation.some((row) => row.id === id),
								),
							),
					);
					void review.start(inConfirmation);
				}}
			/>
		</div>
	);
}

function ImportConfirmation({
	draft,
	review,
	rows,
	open,
	onClose,
	onConfirm,
}: {
	draft: ImportDraft;
	review: ImportReview;
	rows: ImportRow[];
	open: boolean;
	onClose: () => void;
	onConfirm: () => void;
}) {
	const fees = rows.filter((row) => row.category === "Student payments");
	const paid = rows.filter(
		(row) => row.category === "Salaries" && !row.payable,
	);
	const unpaid = rows.filter(
		(row) => row.category === "Salaries" && row.payable,
	);
	const terms = review.context?.terms ?? [];
	const amount = (records: ImportRow[]) =>
		ngn.format(records.reduce((total, row) => total + (row.amount ?? 0), 0));
	const pending = draft.rows.filter((row) =>
		["Needs decision", "Waiting on another row", "Possible duplicate"].includes(
			review.rowState(row).status,
		),
	).length;
	const skipped = draft.rows.filter(
		(row) => review.rowState(row).status === "Skipped",
	).length;
	const inferred = rows.filter(
		(row) => draft.decisions[row.id]?.dateFromRecorded,
	).length;
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
		>
			<DialogContent className="max-h-[88dvh] overflow-y-auto sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>
						Import {rows.length} {rows.length === 1 ? "record" : "records"}?
					</DialogTitle>
					<DialogDescription>
						{draft.name}. Confirm the records and effects below.
					</DialogDescription>
				</DialogHeader>
				<dl className="grid grid-cols-[1fr_auto] gap-2 text-sm">
					{[
						["Student payments", fees],
						["Salary paid", paid],
						["Salary payable", unpaid],
					].map(([label, group]) => (
						<div className="contents" key={String(label)}>
							<dt>
								{String(label)} ({(group as ImportRow[]).length})
							</dt>
							<dd>{amount(group as ImportRow[])}</dd>
						</div>
					))}
				</dl>
				{(pending > 0 || skipped > 0 || inferred > 0) && (
					<p className="text-muted-foreground text-sm">
						{pending} need action · {skipped} skipped · {inferred} transaction
						dates confirmed from recorded dates
					</p>
				)}
				<ul
					className="max-h-52 divide-y overflow-y-auto rounded-md border px-3 text-sm"
					aria-label="Records to import"
				>
					{rows.map((row) => {
						const match = review.verified?.get(row.lineNumber);
						const person = match?.data.counterparties.find(
							(candidate) => candidate.id === match.row.counterpartyId,
						);
						const scope = review.plan.scopes.get(row.id);
						const collection = terms.find(
							(term) => term.id === scope?.collection,
						);
						const fee = terms.find((term) => term.id === scope?.fee);
						return (
							<li key={row.id} className="py-2">
								<div className="flex flex-wrap items-baseline justify-between gap-1">
									<span dir="auto">{person?.name ?? title(row)}</span>
									<span>{ngn.format(row.amount ?? 0)}</span>
								</div>
								<p className="text-muted-foreground text-xs">
									{draft.decisions[row.id]?.date ??
										row.date ??
										"Date unavailable"}
									{collection ? ` · Collected in ${termLabel(collection)}` : ""}
									{collection && fee && fee.id !== collection.id
										? ` · Fee for ${termLabel(fee)}`
										: ""}
								</p>
								{collection && fee && fee.id !== collection.id && (
									<Badge variant="secondary">Cross-term fee</Badge>
								)}
							</li>
						);
					})}
				</ul>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						Cancel
					</Button>
					<Button
						disabled={!rows.length || review.starting || review.verifying}
						onClick={onConfirm}
					>
						Import {rows.length} {rows.length === 1 ? "record" : "records"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function ImportBatch({
	batch,
	review,
}: {
	batch: ImportReview["batches"][number];
	review: ImportReview;
}) {
	const [confirming, setConfirming] = useState(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string>();
	return (
		<section
			aria-label="Imported batch"
			className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm"
		>
			<p className="min-w-0">
				{confirming
					? `Reverse all ${batch.rows} rows (${ngn.format(batch.amount)})? Every payment and charge from this batch is reversed together, or none are.`
					: `${batch.rows} rows imported · ${ngn.format(batch.amount)}. You can undo the whole batch until this term's ledger is closed.`}
				{error && (
					<span role="alert" className="block text-destructive">
						{error}
					</span>
				)}
			</p>
			<div className="flex gap-2">
				{confirming ? (
					<>
						<Button
							size="sm"
							variant="outline"
							disabled={pending}
							onClick={() => setConfirming(false)}
						>
							Keep batch
						</Button>
						<Button
							size="sm"
							variant="destructive"
							disabled={pending}
							onClick={async () => {
								setPending(true);
								setError(undefined);
								try {
									await review.undoJob(batch.jobId);
									setConfirming(false);
								} catch (cause) {
									setError(
										cause instanceof Error
											? cause.message
											: "The batch could not be undone.",
									);
								} finally {
									setPending(false);
								}
							}}
						>
							{pending ? "Undoing…" : "Undo batch"}
						</Button>
					</>
				) : (
					<Button
						size="sm"
						variant="outline"
						onClick={() => setConfirming(true)}
					>
						Undo batch
					</Button>
				)}
			</div>
		</section>
	);
}
