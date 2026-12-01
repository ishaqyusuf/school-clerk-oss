import {
	AssistantUploadError,
	hasAssistantRequestOrigin,
	readBoundedBody,
} from "@/lib/assistant/request";
import { assistantRequestContext } from "@/lib/assistant/context";
import { resolveAssistantActor } from "@api/assistant/actor";
import {
	assistantVoiceNoteStore,
	getVoiceNoteTranscriber,
	transcribeAssistantVoiceNote,
	VoiceNoteRequestError,
} from "@api/assistant/voice-notes";
import { VOICE_NOTE_MAX_BYTES } from "@school-clerk/ai/contracts/voice-notes";
import { TRPCError } from "@trpc/server";

export const maxDuration = 60;
const ENVELOPE = 20_000;
const noStore = { "Cache-Control": "private, no-store" };

/**
 * Transcribe a dictated voice note into a draft. The audio is read in memory
 * and discarded; the transcript is returned to the composer for review and is
 * only sent to the chat model if the user sends it.
 */
export async function POST(request: Request) {
	try {
		if (!hasAssistantRequestOrigin(request))
			return Response.json({ error: "Invalid origin" }, { status: 403 });
		if (
			Number(request.headers.get("content-length") ?? 0) >
			VOICE_NOTE_MAX_BYTES + ENVELOPE
		)
			return Response.json(
				{ error: "Voice notes can be up to 5 MB. Record a shorter note." },
				{ status: 413 },
			);
		const ctx = await assistantRequestContext();
		const actor = await resolveAssistantActor(ctx);
		const body = await readBoundedBody(
			request,
			VOICE_NOTE_MAX_BYTES + ENVELOPE,
		);
		const form = await new Response(body, {
			headers: { "Content-Type": request.headers.get("content-type") ?? "" },
		}).formData();
		const file = form.get("audio");
		const conversationId = form.get("conversationId");
		const seconds = Number(form.get("durationSeconds"));
		if (!(file instanceof File) || typeof conversationId !== "string")
			return Response.json(
				{ error: "Record a voice note first." },
				{ status: 400 },
			);
		const result = await transcribeAssistantVoiceNote({
			bytes: new Uint8Array(await file.arrayBuffer()),
			claimedSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null,
			transcriber: getVoiceNoteTranscriber(),
			store: assistantVoiceNoteStore(ctx.db, actor, conversationId),
			signal: request.signal,
		});
		return Response.json(result, { headers: noStore });
	} catch (error) {
		if (error instanceof VoiceNoteRequestError)
			return Response.json(
				{ error: error.message },
				{ status: error.status, headers: noStore },
			);
		if (error instanceof AssistantUploadError)
			return Response.json(
				{ error: "Voice notes can be up to 5 MB. Record a shorter note." },
				{ status: 413, headers: noStore },
			);
		if (error instanceof TRPCError)
			return Response.json(
				{ error: error.message || "Assistant unavailable." },
				{ status: error.code === "UNAUTHORIZED" ? 401 : 403, headers: noStore },
			);
		return Response.json(
			{ error: "Voice notes are unavailable. Type your message instead." },
			{ status: 400, headers: noStore },
		);
	}
}
