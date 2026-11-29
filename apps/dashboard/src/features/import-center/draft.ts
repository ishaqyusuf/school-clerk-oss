import {
	IMPORT_CENTER_PATH,
	IMPORT_FILE_LIMIT,
	type EntryPoint,
	type ImportDraft,
	type ImportFile,
} from "./model";

export function importDraftKey(
	schoolId?: string | null,
	userId?: string | null,
	sessionId?: string | null,
) {
	return schoolId && userId && sessionId
		? `school-clerk:import:${JSON.stringify([schoolId, userId, sessionId])}`
		: null;
}

export function saveImportDraft(key: string, draft: ImportDraft) {
	sessionStorage.setItem(key, JSON.stringify(draft));
}

export function readImportDraft(key: string): ImportDraft | null {
	const draft = sessionStorage.getItem(key);
	if (!draft) return null;
	try {
		return JSON.parse(draft) as ImportDraft;
	} catch {
		return null;
	}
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
