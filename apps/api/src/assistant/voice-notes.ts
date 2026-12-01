import { getSchoolAiTranscriptionModel } from "@school-clerk/ai/providers";
import {
	assertVoiceNoteDuration,
	cleanVoiceNoteTranscript,
	type VoiceNoteFormat,
	VoiceNoteError,
	validateVoiceNote,
} from "@school-clerk/ai/contracts/voice-notes";
import {
	type Database,
	Prisma,
	withAssistantConversationAccess,
} from "@school-clerk/db";
import { experimental_transcribe as transcribe } from "ai";
import type { AssistantActor } from "./actor";

/** Same per-user cap as chat attachments; a voice note reserves its size while it is read. */
export const ASSISTANT_STORAGE_LIMIT = 20 * 1024 * 1024;
const STALE_RESERVATION_MS = 5 * 60 * 1000;
const PROVIDER_TIMEOUT_MS = 45_000;
const VOICE_NOTE_NAME = "Voice note";

export class VoiceNoteRequestError extends Error {
	constructor(
		readonly status: 400 | 404 | 413 | 429 | 502 | 503,
		message: string,
	) {
		super(message);
	}
}

export type VoiceNoteTranscription = {
	text: string;
	durationSeconds?: number | null;
	language?: string | null;
};

export type VoiceNoteTranscriber = (input: {
	bytes: Uint8Array;
	format: VoiceNoteFormat;
	signal: AbortSignal;
}) => Promise<VoiceNoteTranscription>;

/** Hosted transcription on the server-side OpenAI key; null when it isn't configured. */
export function getVoiceNoteTranscriber(
	model = getSchoolAiTranscriptionModel(),
): VoiceNoteTranscriber | null {
	if (!model) return null;
	return async ({ bytes, signal }) => {
		const result = await transcribe({
			model,
			audio: bytes,
			providerOptions: {
				openai: {
					// No language pin: staff mix Arabic and English in one note.
					prompt:
						"A school office voice note in English, Arabic, or both mixed. It mentions students, parents, guardians, classes, tuition, fees and naira amounts.",
				},
			},
			maxRetries: 0,
			abortSignal: signal,
		});
		return {
			text: result.text,
			durationSeconds: result.durationInSeconds ?? null,
			language: result.language ?? null,
		};
	};
}

type Reservation = { id: string };
export type VoiceNoteStore = {
	reserve(input: {
		size: number;
		format: VoiceNoteFormat;
		now: Date;
	}): Promise<Reservation>;
	release(
		reservation: Reservation,
		outcome: "transcribed" | "failed",
		now: Date,
	): Promise<void>;
};

/**
 * Records a byte-free usage row so voice notes share the daily request limit
 * and the 20 MB storage cap. Audio bytes are never written to the database.
 */
export function assistantVoiceNoteStore(
	db: Database,
	actor: Pick<
		AssistantActor,
		"schoolId" | "userId" | "availableTools" | "config"
	>,
	conversationId: string,
): VoiceNoteStore {
	const owner = { schoolProfileId: actor.schoolId, userId: actor.userId };
	return {
		async reserve({ size, format, now }) {
			const row = await withAssistantConversationAccess(
				db,
				{ ...actor, conversationId, mode: "read" },
				async (tx) => {
					await tx.$queryRaw(
						Prisma.sql`SELECT "id" FROM "SchoolAssistantConfig" WHERE "schoolProfileId"=${actor.schoolId} FOR UPDATE`,
					);
					// A crashed request must not hold storage forever.
					await tx.assistantAttachment.updateMany({
						where: {
							...owner,
							status: "transcribing",
							createdAt: { lt: new Date(now.getTime() - STALE_RESERVATION_MS) },
							deletedAt: null,
						},
						data: { status: "failed", size: 0, deletedAt: now },
					});
					const day = now.toISOString().slice(0, 10);
					const limit = actor.config?.dailyRequestLimit ?? 100;
					const [runs, notes] = await Promise.all([
						tx.assistantUsageReservation.count({ where: { ...owner, day } }),
						tx.assistantAttachment.count({
							where: {
								...owner,
								mediaType: { startsWith: "audio/" },
								createdAt: { gte: new Date(`${day}T00:00:00.000Z`) },
								// Released notes are soft-deleted but still count toward today.
								deletedAt: undefined,
							},
						}),
					]);
					if (runs >= limit || notes >= limit)
						throw new VoiceNoteRequestError(
							429,
							"Assistant usage limit reached for today. Type your message instead, or try again after the daily reset.",
						);
					const usage = await tx.assistantAttachment.aggregate({
						where: { ...owner, deletedAt: null },
						_sum: { size: true },
					});
					if ((usage._sum.size ?? 0) + size > ASSISTANT_STORAGE_LIMIT)
						throw new VoiceNoteRequestError(
							413,
							"Your attachment storage limit is 20 MB. Remove older attachments before recording a voice note.",
						);
					return tx.assistantAttachment.create({
						data: {
							...owner,
							conversationId,
							name: `${VOICE_NOTE_NAME}.${format.extension}`,
							mediaType: format.mediaType,
							size,
							status: "transcribing",
						},
						select: { id: true },
					});
				},
			);
			if (!row)
				throw new VoiceNoteRequestError(404, "Conversation unavailable.");
			return row;
		},
		async release(reservation, outcome, now) {
			await db.assistantAttachment.updateMany({
				where: { id: reservation.id, ...owner },
				data: { status: outcome, size: 0, bytes: null, deletedAt: now },
			});
		},
	};
}

/**
 * Validate, reserve usage, transcribe in memory, then release the reservation.
 * The transcript is returned for the user to review; it is not sent to the chat model.
 */
export async function transcribeAssistantVoiceNote(input: {
	bytes: Uint8Array;
	claimedSeconds: number | null;
	transcriber: VoiceNoteTranscriber | null;
	store: VoiceNoteStore;
	signal?: AbortSignal;
	now?: () => Date;
}) {
	const now = input.now ?? (() => new Date());
	let format: ReturnType<typeof validateVoiceNote>;
	try {
		format = validateVoiceNote(input.bytes, input.claimedSeconds);
	} catch (error) {
		if (error instanceof VoiceNoteError)
			throw new VoiceNoteRequestError(
				error.code === "too_large" ? 413 : 400,
				error.message,
			);
		throw error;
	}
	if (!input.transcriber)
		throw new VoiceNoteRequestError(
			503,
			"Voice notes aren't available right now. Type your message instead.",
		);
	const reservation = await input.store.reserve({
		size: input.bytes.length,
		format,
		now: now(),
	});
	let outcome: "transcribed" | "failed" = "failed";
	try {
		const timeout = AbortSignal.timeout(PROVIDER_TIMEOUT_MS);
		let result: VoiceNoteTranscription;
		try {
			result = await input.transcriber({
				bytes: input.bytes,
				format,
				signal: input.signal
					? AbortSignal.any([input.signal, timeout])
					: timeout,
			});
		} catch {
			throw new VoiceNoteRequestError(
				502,
				"We couldn't read that voice note. Try again, or type your message.",
			);
		}
		const providerSeconds = result.durationSeconds ?? null;
		try {
			assertVoiceNoteDuration(
				providerSeconds != null && providerSeconds >= 0.5
					? providerSeconds
					: null,
			);
			const text = cleanVoiceNoteTranscript(result.text ?? "");
			outcome = "transcribed";
			return {
				text,
				durationSeconds: providerSeconds ?? format.durationSeconds,
				language: result.language ?? null,
			};
		} catch (error) {
			if (error instanceof VoiceNoteError)
				throw new VoiceNoteRequestError(400, error.message);
			throw error;
		}
	} finally {
		await input.store.release(reservation, outcome, now());
	}
}
