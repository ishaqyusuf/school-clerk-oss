import { describe, expect, test } from "bun:test";
import {
	cleanVoiceNoteTranscript,
	detectVoiceNoteFormat,
	formatVoiceNoteSeconds,
	readWavDurationSeconds,
	VOICE_NOTE_MAX_BYTES,
	validateVoiceNote,
	VoiceNoteError,
} from "./voice-notes";

const pad = (head: number[], size = 64) => {
	const bytes = new Uint8Array(size);
	bytes.set(head);
	return bytes;
};
const text = (value: string) => Array.from(value, (c) => c.charCodeAt(0));

/** 16-bit mono PCM WAV of the given length at 8 kHz (16,000 bytes/second). */
function wav(seconds: number) {
	const dataSize = Math.round(seconds * 16000);
	const bytes = new Uint8Array(44 + dataSize);
	const view = new DataView(bytes.buffer);
	bytes.set(text("RIFF"), 0);
	view.setUint32(4, 36 + dataSize, true);
	bytes.set(text("WAVEfmt "), 8);
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, 8000, true);
	view.setUint32(28, 16000, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	bytes.set(text("data"), 36);
	view.setUint32(40, dataSize, true);
	return bytes;
}

const code = (fn: () => unknown) => {
	try {
		fn();
	} catch (error) {
		return error instanceof VoiceNoteError ? error.code : "other";
	}
	return null;
};

describe("voice note formats", () => {
	test("recognises recorder and phone containers by signature", () => {
		expect(
			detectVoiceNoteFormat(pad([0x1a, 0x45, 0xdf, 0xa3]))?.extension,
		).toBe("webm");
		expect(detectVoiceNoteFormat(pad(text("OggS")))?.extension).toBe("ogg");
		expect(
			detectVoiceNoteFormat(pad([0, 0, 0, 0x20, ...text("ftypM4A ")]))
				?.extension,
		).toBe("m4a");
		expect(detectVoiceNoteFormat(pad(text("ID3")))?.extension).toBe("mp3");
		expect(detectVoiceNoteFormat(pad([0xff, 0xfb, 0x90]))?.extension).toBe(
			"mp3",
		);
		expect(detectVoiceNoteFormat(pad(text("fLaC")))?.extension).toBe("flac");
		expect(detectVoiceNoteFormat(wav(1))?.extension).toBe("wav");
	});

	test("refuses raw AAC, images and anything else whatever its declared type", () => {
		expect(detectVoiceNoteFormat(pad([0xff, 0xf1, 0x50]))).toBeNull();
		expect(
			detectVoiceNoteFormat(pad([137, 80, 78, 71, 13, 10, 26, 10])),
		).toBeNull();
		expect(detectVoiceNoteFormat(pad(text("%PDF-1.7")))).toBeNull();
		expect(code(() => validateVoiceNote(pad(text("hello world!")), 3))).toBe(
			"unsupported",
		);
	});
});

describe("voice note limits", () => {
	test("rejects empty and oversized audio before any provider call", () => {
		expect(code(() => validateVoiceNote(new Uint8Array(), 3))).toBe("empty");
		const big = pad(text("OggS"), VOICE_NOTE_MAX_BYTES + 1);
		expect(code(() => validateVoiceNote(big, 30))).toBe("too_large");
		const atLimit = pad(text("OggS"), VOICE_NOTE_MAX_BYTES);
		expect(validateVoiceNote(atLimit, 30).extension).toBe("ogg");
	});

	test("allows up to two minutes (plus a short timer grace) and refuses longer", () => {
		const ogg = pad(text("OggS"));
		expect(validateVoiceNote(ogg, 120).durationSeconds).toBe(120);
		expect(validateVoiceNote(ogg, 124).durationSeconds).toBe(124);
		expect(code(() => validateVoiceNote(ogg, 126))).toBe("too_long");
		expect(code(() => validateVoiceNote(ogg, 0.2))).toBe("too_short");
		expect(validateVoiceNote(ogg, null).durationSeconds).toBeNull();
	});

	test("measures WAV from its header instead of trusting the client", () => {
		expect(readWavDurationSeconds(wav(2.5))).toBeCloseTo(2.5, 3);
		expect(validateVoiceNote(wav(3), 1).durationSeconds).toBeCloseTo(3, 3);
		// 130 s of 8 kHz audio is 2.08 MB — under the byte cap but over the time cap.
		expect(code(() => validateVoiceNote(wav(130), 10))).toBe("too_long");
	});
});

describe("voice note transcript", () => {
	test("keeps mixed Arabic and English, collapses spacing, refuses silence", () => {
		expect(
			cleanVoiceNoteTranscript(
				"  Aisha's mother   paid ٣٠٠٠ رسوم today\n\n\n\nthanks ",
			),
		).toBe("Aisha's mother paid ٣٠٠٠ رسوم today\n\nthanks");
		expect(code(() => cleanVoiceNoteTranscript("  \n "))).toBe("no_speech");
		expect(cleanVoiceNoteTranscript("a".repeat(5000))).toHaveLength(4000);
	});

	test("formats timer labels", () => {
		expect(formatVoiceNoteSeconds(0)).toBe("0:00");
		expect(formatVoiceNoteSeconds(74.9)).toBe("1:14");
		expect(formatVoiceNoteSeconds(120)).toBe("2:00");
	});
});
