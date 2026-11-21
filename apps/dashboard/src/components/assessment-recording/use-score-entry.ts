"use client";

import { parseScoreInput } from "@/components/assessment-recording/score-entry";
import type { ScoreSaveRequest } from "@/components/assessment-recording/score-save-queue";
import {
	getScoreSaveQueue,
	useScoreSaveEntry,
} from "@/components/assessment-recording/score-save-status";
import { useEffect, useRef, useState } from "react";

export type ScoreResult = {
	id?: number | null;
	obtained?: number | null;
	percentageScore?: number | null;
	studentTermFormId?: string | null;
	studentId?: string | null;
};

export type ScoreEntryTarget = {
	assessmentId: number;
	obtainable: number | null;
	studentTermFormId: string;
	studentId: string | undefined;
	departmentSubjectId: string;
	publicToken?: string | null;
	publicAccessGrant?: string | null;
	result?: ScoreResult | null;
};

export const formatScore = (value: number | null | undefined) =>
	value != null ? String(value) : "";

/**
 * One score's editing state, shared by the desktop table cell and the phone
 * student sheet: local text, validation, the page outbox (debounced saves,
 * retries) and the brief "saved" tick.
 */
export function useScoreEntry({
	assessmentId,
	obtainable,
	studentTermFormId,
	studentId,
	departmentSubjectId,
	publicToken,
	publicAccessGrant,
	result,
}: ScoreEntryTarget) {
	const canonicalValue = formatScore(result?.obtained);
	const [localValue, setLocalValue] = useState<string>(canonicalValue);
	const [invalidReason, setInvalidReason] = useState<string | null>(null);
	const [justSaved, setJustSaved] = useState(false);
	const hasPendingLocalValueRef = useRef(false);
	const invalidReasonRef = useRef<string | null>(null);
	const lastCanonicalValueRef = useRef(canonicalValue);
	const saveKey = `${studentTermFormId}:${assessmentId}`;
	const queued = useScoreSaveEntry(saveKey);

	useEffect(() => {
		if (canonicalValue === lastCanonicalValueRef.current) return;

		lastCanonicalValueRef.current = canonicalValue;
		if (!hasPendingLocalValueRef.current) {
			setLocalValue(canonicalValue);
		}
	}, [canonicalValue]);

	// A value still in the outbox (typed before a subject switch or reload)
	// wins over the possibly stale server value.
	useEffect(() => {
		const pending = getScoreSaveQueue()?.getEntryState(saveKey);
		if (!pending) return;
		hasPendingLocalValueRef.current = true;
		setLocalValue(formatScore(pending.value));
	}, [saveKey]);

	// The outbox only reports "saved" when nothing newer is queued for this cell.
	useEffect(() => {
		const queue = getScoreSaveQueue();
		if (!queue) return;
		let checkTimer: ReturnType<typeof setTimeout> | undefined;
		const unsubscribe = queue.onSaved(saveKey, (saved) => {
			// Keep text the user is still fixing; it was never queued.
			if (invalidReasonRef.current) return;
			hasPendingLocalValueRef.current = false;
			setLocalValue(formatScore(saved.obtained));
			setJustSaved(true);
			clearTimeout(checkTimer);
			checkTimer = setTimeout(() => setJustSaved(false), 1500);
		});
		return () => {
			unsubscribe();
			clearTimeout(checkTimer);
		};
	}, [saveKey]);

	const buildRequest = (obtained: number | null): ScoreSaveRequest =>
		publicToken
			? {
					kind: "public",
					payload: {
						id: result?.id,
						obtained,
						assessmentId,
						studentTermId: studentTermFormId,
						studentId: studentId ?? "",
						departmentSubjectId,
						token: publicToken,
						accessGrant: publicAccessGrant,
					},
				}
			: {
					kind: "authenticated",
					payload: {
						id: result?.id,
						obtained,
						assessmentId,
						studentTermId: studentTermFormId,
						studentId: studentId ?? "",
						departmentId: departmentSubjectId,
					},
				};

	const setInvalid = (reason: string | null) => {
		invalidReasonRef.current = reason;
		setInvalidReason(reason);
	};

	const updateValue = (value: string) => {
		setLocalValue(value);
		setJustSaved(false);
		hasPendingLocalValueRef.current = true;
		const queue = getScoreSaveQueue();
		const parsed = parseScoreInput(value, obtainable);
		if (parsed.error) {
			// Invalid input is never sent; drop any older unsent value too.
			queue?.cancel(saveKey);
			setInvalid(parsed.error);
			return;
		}
		setInvalid(null);
		queue?.enqueue(saveKey, buildRequest(parsed.value));
	};

	const restoreSavedValue = () => {
		getScoreSaveQueue()?.cancel(saveKey);
		hasPendingLocalValueRef.current = false;
		setInvalid(null);
		setLocalValue(canonicalValue);
	};

	/** Sends right away instead of waiting for the debounce; the outbox keeps retrying. */
	const flush = () => getScoreSaveQueue()?.flush(saveKey);

	const saveFailed = queued?.status === "failed";
	const saveRetrying = queued?.status === "retrying";
	const statusMessage =
		invalidReason ??
		(saveFailed
			? `Not saved: ${queued?.error ?? "the server rejected this score"}`
			: saveRetrying
				? "Not saved yet. Retrying automatically."
				: undefined);

	return {
		localValue,
		invalidReason,
		justSaved,
		saveFailed,
		saveRetrying,
		statusMessage,
		updateValue,
		restoreSavedValue,
		flush,
	};
}
