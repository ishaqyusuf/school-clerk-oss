"use client";
import {
	draftHref,
	importDraftKey,
	prepareImportDraft,
	saveImportDraft,
} from "@/features/import-center/draft";
import { useAuth } from "@/hooks/use-auth";
import { type Ref, useImperativeHandle, useRef, useState } from "react";
import { Button } from "@school-clerk/ui/button";
import { FileSpreadsheet, Paperclip, X } from "lucide-react";
import Link from "next/link";
import type { useAssistantController } from "./use-assistant-controller";
import { isVoiceNoteFile, VOICE_NOTE_ACCEPT } from "./assistant-voice-note";
export type AssistantAttachmentActions = { upload: (file: File) => void };
export function AssistantAttachments({
	controller: c,
	ref,
	onAudio,
}: {
	controller: ReturnType<typeof useAssistantController>;
	ref?: Ref<AssistantAttachmentActions>;
	/** Audio becomes a voice-note transcript instead of a stored attachment. */
	onAudio?: (file: File) => void;
}) {
	const fileInput = useRef<HTMLInputElement>(null);
	const uploadLock = useRef(false);
	const [uploading, setUploading] = useState(false);
	const [names, setNames] = useState<Record<string, string>>({});
	const [importLink, setImportLink] = useState<{
		scope: string;
		href: string;
		name: string;
	}>();
	const auth = useAuth();
	const workspaceKey =
		auth.profile?.auth?.userId === auth.id
			? importDraftKey(auth.profile?.schoolId, auth.id)
			: null;
	const liveKey = useRef(workspaceKey);
	liveKey.current = workspaceKey;
	async function upload(file: File) {
		if (onAudio && isVoiceNoteFile(file)) {
			if (fileInput.current) fileInput.current.value = "";
			onAudio(file);
			return;
		}
		if (uploadLock.current || c.busy) return;
		uploadLock.current = true;
		setUploading(true);
		try {
			if (/\.(csv|xlsx)$/i.test(file.name)) {
				if (!workspaceKey)
					throw new Error("Your school workspace is still loading.");
				const draft = await prepareImportDraft(file, "Assistant");
				if (liveKey.current !== workspaceKey) return;
				saveImportDraft(workspaceKey, draft);
				setImportLink({
					scope: workspaceKey,
					href: draftHref(draft),
					name: draft.name,
				});
				return;
			}
			if (c.state.attachmentIds.length >= 5)
				throw new Error("Remove a chat attachment to add another.");
			const conversationId =
				c.state.conversationId ?? (await c.api.assistant.create.mutate()).id;
			c.state.set({ conversationId });
			const form = new FormData();
			form.set("conversationId", conversationId);
			form.set("file", file);
			const response = await fetch("/api/assistant/attachments", {
				method: "POST",
				body: form,
			});
			const data = await response.json();
			if (!response.ok) throw new Error(data.error ?? "Upload failed");
			setNames((prev) => ({ ...prev, [data.id]: file.name }));
			c.state.set({ attachmentIds: [...c.state.attachmentIds, data.id] });
		} catch (error) {
			c.setError(error instanceof Error ? error.message : "Upload failed");
		} finally {
			uploadLock.current = false;
			setUploading(false);
			if (fileInput.current) fileInput.current.value = "";
		}
	}
	useImperativeHandle(ref, () => ({ upload }));
	return (
		<div className="flex flex-wrap items-center gap-1">
			<input
				ref={fileInput}
				type="file"
				accept={`.txt,.csv,.xlsx,.pdf,.png,.jpg,.jpeg${onAudio ? `,${VOICE_NOTE_ACCEPT}` : ""}`}
				className="sr-only"
				aria-label="Attach a file"
				onChange={(e) => {
					const file = e.target.files?.[0];
					if (file) void upload(file);
				}}
			/>
			<Button
				type="button"
				size="sm"
				variant="ghost"
				disabled={uploading || c.busy}
				onClick={() => fileInput.current?.click()}
			>
				<Paperclip className="mr-1 size-4" />
				{uploading ? "Uploading…" : "Attach file"}
			</Button>
			{importLink && workspaceKey === importLink.scope && (
				<Button asChild size="sm" variant="outline">
					<Link href={importLink.href}>
						<FileSpreadsheet className="size-4" />
						<span className="max-w-52 truncate">
							Review import · {importLink.name}
						</span>
					</Link>
				</Button>
			)}
			{c.state.attachmentIds.map((id) => (
				<span
					key={id}
					className="flex max-w-full items-center gap-1 rounded border px-2 text-xs"
				>
					<span className="truncate">{names[id] ?? "Attached file"}</span>
					<Button
						type="button"
						variant="ghost"
						size="icon"
						aria-label="Remove attachment"
						onClick={async () => {
							const response = await fetch(`/api/assistant/attachments/${id}`, {
								method: "DELETE",
							});
							if (response.ok)
								c.state.set({
									attachmentIds: c.state.attachmentIds.filter(
										(item) => item !== id,
									),
								});
							else c.setError("Attachment could not be removed.");
						}}
					>
						<X className="size-3" />
					</Button>
				</span>
			))}
		</div>
	);
}
