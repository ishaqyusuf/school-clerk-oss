/**
 * Voice notes dictated into the Assistant composer.
 *
 * Audio is only transcribed: the bytes are never stored, and the transcript
 * becomes an editable draft. Nothing reaches the chat model until the user
 * sends that draft as an ordinary message.
 */
export const VOICE_NOTE_MAX_SECONDS = 120;
export const VOICE_NOTE_MIN_SECONDS = 0.5;
/** 2 minutes of phone m4a (~128 kbps) is ~2 MB; mp3 at 320 kbps is ~4.8 MB. */
export const VOICE_NOTE_MAX_BYTES = 5 * 1024 * 1024;
/** Provider-reported durations may run slightly past the client's timer. */
export const VOICE_NOTE_DURATION_GRACE_SECONDS = 5;
export const VOICE_NOTE_MAX_TRANSCRIPT_CHARS = 4000;

export type VoiceNoteFormat = {
	/** Canonical media type for the detected container. */
	mediaType: string;
	/** File extension the transcription provider uses to pick a decoder. */
	extension: "webm" | "ogg" | "m4a" | "mp3" | "wav" | "flac";
};

export class VoiceNoteError extends Error {
	constructor(
		readonly code:
			| "empty"
			| "too_large"
			| "too_long"
			| "too_short"
			| "unsupported"
			| "no_speech",
		message: string,
	) {
		super(message);
	}
}

const ascii = (bytes: Uint8Array, start: number, end: number) =>
	String.fromCharCode(...bytes.slice(start, end));

/** Identify the audio container from its leading bytes; declared types are not trusted. */
export function detectVoiceNoteFormat(
	bytes: Uint8Array,
): VoiceNoteFormat | null {
	if (bytes.length < 12) return null;
	if (
		bytes[0] === 0x1a &&
		bytes[1] === 0x45 &&
		bytes[2] === 0xdf &&
		bytes[3] === 0xa3
	)
		return { mediaType: "audio/webm", extension: "webm" };
	if (ascii(bytes, 0, 4) === "OggS")
		return { mediaType: "audio/ogg", extension: "ogg" };
	if (ascii(bytes, 4, 8) === "ftyp")
		return { mediaType: "audio/mp4", extension: "m4a" };
	if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WAVE")
		return { mediaType: "audio/wav", extension: "wav" };
	if (ascii(bytes, 0, 4) === "fLaC")
		return { mediaType: "audio/flac", extension: "flac" };
	if (ascii(bytes, 0, 3) === "ID3")
		return { mediaType: "audio/mpeg", extension: "mp3" };
	// MPEG audio frame sync. Layer bits 00 are raw AAC (ADTS), which is refused.
	const second = bytes[1] ?? 0;
	if (bytes[0] === 0xff && (second & 0xe0) === 0xe0 && (second & 0x06) !== 0)
		return { mediaType: "audio/mpeg", extension: "mp3" };
	return null;
}

/** Exact duration for PCM WAV from its header; null for compressed formats. */
export function readWavDurationSeconds(bytes: Uint8Array): number | null {
	if (ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 12) !== "WAVE")
		return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let offset = 12;
	let byteRate = 0;
	while (offset + 8 <= bytes.length) {
		const id = ascii(bytes, offset, offset + 4);
		const size = view.getUint32(offset + 4, true);
		if (id === "fmt " && offset + 16 <= bytes.length)
			byteRate = view.getUint32(offset + 16, true);
		if (id === "data")
			return byteRate
				? Math.min(size, bytes.length - offset - 8) / byteRate
				: null;
		offset += 8 + size + (size % 2);
	}
	return null;
}

/**
 * Validate an uploaded or recorded voice note before any provider call.
 * `claimedSeconds` comes from the recorder timer or the audio element's metadata.
 */
export function validateVoiceNote(
	bytes: Uint8Array,
	claimedSeconds: number | null | undefined,
): VoiceNoteFormat & { durationSeconds: number | null } {
	if (!bytes.length)
		throw new VoiceNoteError("empty", "The recording is empty. Try again.");
	if (bytes.length > VOICE_NOTE_MAX_BYTES)
		throw new VoiceNoteError(
			"too_large",
			"Voice notes can be up to 5 MB. Record a shorter note.",
		);
	const format = detectVoiceNoteFormat(bytes);
	if (!format)
		throw new VoiceNoteError(
			"unsupported",
			"Use a voice note in M4A, MP3, OGG, WebM, WAV or FLAC format.",
		);
	const measured =
		format.extension === "wav" ? readWavDurationSeconds(bytes) : null;
	const claimed =
		typeof claimedSeconds === "number" && Number.isFinite(claimedSeconds)
			? claimedSeconds
			: null;
	const durationSeconds = measured ?? claimed;
	assertVoiceNoteDuration(durationSeconds);
	return { ...format, durationSeconds };
}

/** Shared by request validation and the provider-reported duration check. */
export function assertVoiceNoteDuration(seconds: number | null | undefined) {
	if (seconds == null) return;
	if (seconds > VOICE_NOTE_MAX_SECONDS + VOICE_NOTE_DURATION_GRACE_SECONDS)
		throw new VoiceNoteError(
			"too_long",
			"Voice notes can be up to 2 minutes. Record a shorter note.",
		);
	if (seconds < VOICE_NOTE_MIN_SECONDS)
		throw new VoiceNoteError(
			"too_short",
			"That recording is too short. Record a little longer and try again.",
		);
}

/** Collapse provider whitespace and bound the draft the user will review. */
export function cleanVoiceNoteTranscript(text: string) {
	const cleaned = text
		// Drop control characters other than tab and newline.
		.replace(/\p{Cc}/gu, (char) => (char === "\n" || char === "\t" ? char : ""))
		.replace(/[ \t]+/g, " ")
		.replace(/\n{3,}/g, "\n\n")
		.trim()
		.slice(0, VOICE_NOTE_MAX_TRANSCRIPT_CHARS);
	if (!cleaned)
		throw new VoiceNoteError(
			"no_speech",
			"No speech was heard. Try again closer to the microphone.",
		);
	return cleaned;
}

export function formatVoiceNoteSeconds(seconds: number) {
	const whole = Math.max(0, Math.floor(seconds));
	return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
