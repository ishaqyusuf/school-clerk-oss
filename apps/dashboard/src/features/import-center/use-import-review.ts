"use client";

import { useTRPC, useTRPCClient } from "@/trpc/client";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	getPaymentGroups,
	splitImportRow,
	type Decision,
	type ImportDraft,
	type ImportRow,
	type ReviewStatus,
	type Verification,
} from "./model";

type VerifiedRow = {
	key: string;
	data: Verification;
	row: Verification["rows"][number];
};
const complete = new Set([
	"COMPLETED",
	"COMPLETED_WITH_FAILURES",
	"FAILED",
	"CANCELLED",
]);

export function useImportReview(
	draft: ImportDraft,
	updateDraft: (update: (draft: ImportDraft) => ImportDraft) => void,
) {
	const client = useTRPCClient();
	const trpc = useTRPC();
	const queryClient = useQueryClient();
	const [verifications, setVerifications] = useState<{
		plan: string;
		rows: Map<number, VerifiedRow>;
		errors: string[];
	}>();
	const [revision, setRevision] = useState(0);
	const [starting, setStarting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const startLock = useRef(false);
	const {
		data: context,
		isError: termsError,
		refetch: reloadTerms,
	} = useQuery(trpc.finance.getImportCenterTerms.queryOptions());
	const plan = useMemo(
		() =>
			getPaymentGroups(
				draft,
				context?.terms ?? [],
				context?.currentTermId ?? null,
			),
		[draft, context],
	);
	const planKey = JSON.stringify([...plan.groups]);
	const priorPlan = useRef(plan);
	priorPlan.current = plan;
	const activePlan = `${planKey}:${revision}`;
	const retry = useCallback(() => setRevision((previous) => previous + 1), []);
	const verified =
		verifications?.plan === activePlan ? verifications.rows : undefined;
	const jobIds = useMemo(() => Object.keys(draft.jobs), [draft.jobs]);
	const queryJobs = useQueries({
		queries: jobIds.map((jobId) =>
			trpc.finance.getPaymentImportJob.queryOptions(
				{ jobId },
				{
					refetchInterval: (query) =>
						query.state.status === "error" ||
						complete.has(query.state.data?.status ?? "")
							? false
							: 2_500,
					enabled: true,
				},
			),
		),
	});
	const receipts = new Map<
		string,
		{
			status: ReviewStatus;
			reason?: string;
			jobId: string;
			failed?: boolean;
			undo?: { id: string; expires: number };
		}
	>();
	const finishedJobs = queryJobs
		.map((job) =>
			job.data && complete.has(job.data.status)
				? `${job.data.id}:${job.data.status}`
				: "",
		)
		.join("|");
	for (const [index, jobId] of jobIds.entries()) {
		const query = queryJobs[index];
		const job = query?.data;
		for (const id of draft.jobs[jobId] ?? []) {
			const line = draft.rows.find((row) => row.id === id)?.lineNumber;
			const result = job?.rows.find((row) => row.lineNumber === line);
			const failed = Boolean(
				result?.status === "FAILED" ||
					(job &&
						complete.has(job.status) &&
						result?.status !== "IMPORTED" &&
						result?.status !== "SKIPPED"),
			);
			receipts.set(id, {
				status:
					result?.status === "IMPORTED"
						? "Imported"
						: result?.status === "SKIPPED"
							? "Skipped"
							: failed
								? "Needs decision"
								: "Importing",
				jobId,
				failed,
				undo:
					result?.undoExpiresAt && complete.has(job?.status ?? "")
						? { id: result.id, expires: result.undoExpiresAt }
						: undefined,
				reason:
					result?.reason ??
					(failed
						? (job?.errorMessage ?? "The import job could not finish.")
						: query?.isError
							? "The import status is unavailable. Reopen the draft to retry reading it."
							: undefined),
			});
		}
	}

	const batches = jobIds.flatMap((jobId, index) => {
		const job = queryJobs[index]?.data;
		if (!job || !complete.has(job.status)) return [];
		const imported = job.rows.filter((row) => row.status === "IMPORTED");
		const expiries = imported.flatMap((row) =>
			row.undoExpiresAt ? [row.undoExpiresAt] : [],
		);
		if (!imported.length || expiries.length !== imported.length) return [];
		return [
			{
				jobId,
				rows: imported.length,
				amount: imported.reduce(
					(sum, row) =>
						sum + Number((row.payload as { amount?: number }).amount ?? 0),
					0,
				),
				expires: Math.min(...expiries),
			},
		];
	});

	useEffect(() => {
		if (!finishedJobs.replaceAll("|", "")) return;
		for (const key of [
			trpc.finance.getPayments.queryKey(),
			trpc.finance.getCharges.queryKey(),
			trpc.finance.getLedgerEntries.queryKey(),
			trpc.finance.getWorkspaceSummary.queryKey(),
		]) {
			void queryClient.invalidateQueries({ queryKey: key });
		}
		retry();
	}, [finishedJobs, queryClient, retry, trpc]);

	useEffect(() => {
		if (!context) return;
		const controller = new AbortController();
		const groups = [...priorPlan.current.groups];
		const rows = new Map<number, VerifiedRow>();
		const errors: string[] = [];
		const verify = async () => {
			while (!controller.signal.aborted) {
				const next = groups.shift();
				if (!next) return;
				const [key, group] = next;
				try {
					const data = await client.finance.verifyPaymentImport.mutate(group, {
						signal: controller.signal,
					});
					for (const row of data.rows)
						rows.set(row.lineNumber, { key, row, data });
				} catch (error) {
					if (!controller.signal.aborted)
						errors.push(
							error instanceof Error ? error.message : "Verification failed.",
						);
				}
			}
		};
		void Promise.all([verify(), verify(), verify()]).then(() => {
			if (!controller.signal.aborted)
				setVerifications({ plan: activePlan, rows, errors });
		});
		return () => controller.abort();
	}, [activePlan, client, context]);

	function decide(id: string, decision: Decision) {
		updateDraft((previous) => ({
			...previous,
			decisions: {
				...previous.decisions,
				[id]: { ...previous.decisions[id], ...decision },
			},
		}));
	}

	function decideMany(ids: string[], decision: Decision) {
		updateDraft((previous) => {
			const decisions = { ...previous.decisions };
			for (const id of ids) decisions[id] = { ...decisions[id], ...decision };
			return { ...previous, decisions };
		});
	}

	// After a merge, rows linked to a retired copy follow the kept record.
	function remapPerson(fromIds: string[], toId: string) {
		updateDraft((previous) => {
			const decisions = { ...previous.decisions };
			for (const [id, decision] of Object.entries(decisions))
				if (
					decision.counterpartyId &&
					fromIds.includes(decision.counterpartyId)
				)
					decisions[id] = { ...decision, counterpartyId: toId };
			return { ...previous, decisions };
		});
		retry();
	}

	function splitRow(
		row: ImportRow,
		parts: Array<{ name: string; amount: number }>,
		type: NonNullable<ImportRow["type"]>,
	) {
		updateDraft((previous) => splitImportRow(previous, row, parts, type));
	}

	function mapRow(row: ImportRow) {
		updateDraft((previous) => ({
			...previous,
			rows: previous.rows.map((current) =>
				current.id === row.id ? row : current,
			),
		}));
	}

	function rowState(row: ImportRow): { status: ReviewStatus; reason?: string } {
		const decision = draft.decisions[row.id];
		if (decision?.skipped) return { status: "Skipped" };
		const receipt = receipts.get(row.id);
		if (receipt) return receipt;
		if (decision?.profileCreated)
			return { status: "Imported", reason: "Profile linked to this draft." };
		if (row.category === "Students" || row.category === "Staff")
			return {
				status: "Needs decision",
				reason: "Review matching profiles or create a separate record.",
			};
		if (row.category === "Unmapped rows")
			return {
				status: "Needs decision",
				reason: "Confirm the record type and allocation from the source.",
			};
		const scope = plan.scopes.get(row.id);
		if (scope?.problem)
			return {
				status:
					row.dependency && scope.problem.startsWith("Import the linked")
						? "Waiting on another row"
						: "Needs decision",
				reason: scope.problem,
			};
		const result = verified?.get(row.lineNumber)?.row;
		const possibleDuplicate =
			result?.duplicate ||
			(row.bankReference &&
				(plan.referenceCounts.get(row.bankReference) ?? 0) > 1);
		if (!decision?.allowDuplicate && possibleDuplicate)
			return {
				status: "Possible duplicate",
				reason: "A matching payment or bank reference already exists.",
			};
		if (
			!decision?.priorPostingReviewed &&
			/imported locally/i.test(row.statusHint)
		)
			return {
				status: "Possible duplicate",
				reason: "The source marks this record as already posted locally.",
			};
		if (result?.status === "READY") return { status: "Ready" };
		return {
			status: "Needs decision",
			reason:
				result?.blockers.join(" ") ||
				(verified
					? "This row could not be verified."
					: "Checking the school ledger…"),
		};
	}

	async function start(rows: ImportRow[]) {
		if (startLock.current) return;
		startLock.current = true;
		setStarting(true);
		setError(null);
		try {
			for (const [key, scope] of plan.groups) {
				const selected = rows.flatMap((row) => {
					const match = verified?.get(row.lineNumber);
					return match?.key === key && rowState(row).status === "Ready"
						? [{ id: row.id, values: match.row }]
						: [];
				});
				if (!selected.length) continue;
				const { rows: _preview, ...target } = scope;
				const job = await client.finance.startPaymentImportJob.mutate({
					...target,
					sourceFileName: draft.name,
					rows: selected.map((row) => row.values),
				});
				if (!job) throw new Error("The import job could not be opened.");
				updateDraft((previous) => ({
					...previous,
					jobs: { ...previous.jobs, [job.id]: selected.map((row) => row.id) },
				}));
			}
		} catch (error) {
			setError(
				error instanceof Error ? error.message : "Could not start the import.",
			);
			retry();
		} finally {
			startLock.current = false;
			setStarting(false);
		}
	}

	return {
		client,
		context,
		termsError,
		reloadTerms,
		plan,
		verified,
		receipts,
		rowState,
		decide,
		decideMany,
		remapPerson,
		splitRow,
		mapRow,
		start,
		starting,
		error,
		retry,
		verificationErrors:
			verifications?.plan === activePlan ? verifications.errors : [],
		verifying: Boolean(context && !verified),
		undo: async (jobId: string, rowId: string) => {
			await client.finance.undoPaymentImportRow.mutate({ jobId, rowId });
			await queryClient.invalidateQueries({
				queryKey: trpc.finance.getPaymentImportJob.queryKey({ jobId }),
			});
			await Promise.all(
				[
					trpc.finance.getPayments.queryKey(),
					trpc.finance.getCharges.queryKey(),
					trpc.finance.getLedgerEntries.queryKey(),
				].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
			);
			retry();
		},
		batches,
		undoJob: async (jobId: string) => {
			await client.finance.undoPaymentImportJob.mutate({ jobId });
			await queryClient.invalidateQueries({
				queryKey: trpc.finance.getPaymentImportJob.queryKey({ jobId }),
			});
			await Promise.all(
				[
					trpc.finance.getPayments.queryKey(),
					trpc.finance.getCharges.queryKey(),
					trpc.finance.getLedgerEntries.queryKey(),
					trpc.finance.getWorkspaceSummary.queryKey(),
				].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
			);
			retry();
		},
		retryJob: async (jobId: string) => {
			try {
				setError(null);
				await client.finance.retryPaymentImportJob.mutate({ jobId });
				await queryClient.invalidateQueries({
					queryKey: trpc.finance.getPaymentImportJob.queryKey({ jobId }),
				});
			} catch (error) {
				setError(error instanceof Error ? error.message : "Retry failed.");
			}
		},
	};
}

export type ImportReview = ReturnType<typeof useImportReview>;
