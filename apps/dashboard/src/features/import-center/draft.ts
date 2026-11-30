import {
	IMPORT_CENTER_PATH,
	IMPORT_FILE_LIMIT,
	type EntryPoint,
	type ImportDraft,
	type ImportFile,
} from "./model";

const draftPrefix = "school-clerk:import:";

/**
 * Drafts persist on this device per school and user, so a review can be
 * closed and resumed later. Signing out clears them (see clearImportDrafts).
 */
export function importDraftKey(
	schoolId?: string | null,
	userId?: string | null,
) {
	return schoolId && userId
		? `${draftPrefix}${JSON.stringify([schoolId, userId])}`
		: null;
}

/** The earlier per-tab key, read once so an open review is not lost. */
export function legacyImportDraftKey(
	schoolId?: string | null,
	userId?: string | null,
	sessionId?: string | null,
) {
	return schoolId && userId && sessionId
		? `${draftPrefix}${JSON.stringify([schoolId, userId, sessionId])}`
		: null;
}

export function saveImportDraft(
	key: string,
	draft: ImportDraft,
	options: { keepSavedAt?: boolean } = {},
) {
	localStorage.setItem(
		key,
		JSON.stringify({
			...draft,
			savedAt:
				options.keepSavedAt && draft.savedAt
					? draft.savedAt
					: new Date().toISOString(),
		}),
	);
}

/** Milliseconds of a draft's last save, for picking the newer copy. */
export const savedTime = (draft?: ImportDraft | null) =>
	draft?.savedAt ? Date.parse(draft.savedAt) || 0 : 0;

function parseDraft(value: string | null) {
	if (!value) return null;
	try {
		return JSON.parse(value) as ImportDraft;
	} catch {
		return null;
	}
}

export function readImportDraft(
	key: string,
	legacyKey?: string | null,
): ImportDraft | null {
	const saved = parseDraft(localStorage.getItem(key));
	if (saved || !legacyKey) return saved;
	const legacy = parseDraft(sessionStorage.getItem(legacyKey));
	if (legacy) {
		saveImportDraft(key, legacy);
		sessionStorage.removeItem(legacyKey);
	}
	return legacy;
}

export function discardImportDraft(key: string) {
	localStorage.removeItem(key);
}

/** Removes every saved import draft on this device. */
export function clearImportDrafts() {
	for (const store of [localStorage, sessionStorage])
		for (const key of Object.keys(store))
			if (key.startsWith(draftPrefix)) store.removeItem(key);
}

export function draftHref(draft: ImportDraft) {
	return `${IMPORT_CENTER_PATH}?draft=${encodeURIComponent(draft.id)}`;
}

export async function prepareImportDraft(
	file: File,
	entry: EntryPoint,
	suggestColumns = false,
): Promise<ImportDraft> {
	if (file.size > IMPORT_FILE_LIMIT)
		throw new Error("Choose a file up to 2 MB.");
	const form = new FormData();
	form.set("file", file);
	form.set("suggestColumns", String(suggestColumns));
	const response = await fetch("/api/import-center/parse", {
		method: "POST",
		body: form,
	});
	const data = await response.json();
	if (!response.ok)
		throw new Error(data.error ?? "The file could not be prepared.");
	return {
		...(data as ImportFile),
		id: crypto.randomUUID(),
		entry,
		decisions: {},
		jobs: {},
	};
}
