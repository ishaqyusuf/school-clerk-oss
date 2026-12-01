import { describe, expect, test } from "bun:test";
import {
	transcribeAssistantVoiceNote,
	type VoiceNoteStore,
	type VoiceNoteTranscriber,
	VoiceNoteRequestError,
} from "./voice-notes";

const ogg = () => {
	const bytes = new Uint8Array(2048);
	bytes.set([0x4f, 0x67, 0x67, 0x53]);
	return bytes;
};

function fakeStore(fail?: VoiceNoteRequestError) {
	const events: string[] = [];
	const store: VoiceNoteStore = {
		async reserve({ size, format }) {
			if (fail) throw fail;
			events.push(`reserve:${size}:${format.extension}`);
			return { id: "note-1" };
		},
		async release(reservation, outcome) {
			events.push(`release:${reservation.id}:${outcome}`);
		},
	};
	return { store, events };
}

async function status(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (error) {
		if (error instanceof VoiceNoteRequestError) return error.status;
		throw error;
	}
	return 200;
}

describe("assistant voice-note transcription", () => {
	test("returns an editable draft and releases the usage row as transcribed", async () => {
		const { store, events } = fakeStore();
		const seen: number[] = [];
		const transcriber: VoiceNoteTranscriber = async ({ bytes, format }) => {
			seen.push(bytes.length);
			expect(format.extension).toBe("ogg");
			return {
				text: " Aisha's mother paid 3,000 tuition today، شكرا ",
				durationSeconds: 6,
				language: "en",
			};
		};
		const result = await transcribeAssistantVoiceNote({
			bytes: ogg(),
			claimedSeconds: 6,
			transcriber,
			store,
		});
		expect(result.text).toBe("Aisha's mother paid 3,000 tuition today، شكرا");
		expect(result.durationSeconds).toBe(6);
		expect(seen).toEqual([2048]);
		expect(events).toEqual(["reserve:2048:ogg", "release:note-1:transcribed"]);
	});

	test("refuses over-long and oversized notes without reserving or calling the provider", async () => {
		const { store, events } = fakeStore();
		let calls = 0;
		const transcriber: VoiceNoteTranscriber = async () => {
			calls++;
			return { text: "x" };
		};
		expect(
			await status(
				transcribeAssistantVoiceNote({
					bytes: ogg(),
					claimedSeconds: 180,
					transcriber,
					store,
				}),
			),
		).toBe(400);
		const huge = new Uint8Array(5 * 1024 * 1024 + 1);
		huge.set([0x4f, 0x67, 0x67, 0x53]);
		expect(
			await status(
				transcribeAssistantVoiceNote({
					bytes: huge,
					claimedSeconds: 30,
					transcriber,
					store,
				}),
			),
		).toBe(413);
		expect(calls).toBe(0);
		expect(events).toEqual([]);
	});

	test("reports an unavailable provider as 503 before touching usage", async () => {
		const { store, events } = fakeStore();
		expect(
			await status(
				transcribeAssistantVoiceNote({
					bytes: ogg(),
					claimedSeconds: 5,
					transcriber: null,
					store,
				}),
			),
		).toBe(503);
		expect(events).toEqual([]);
	});

	test("passes daily-limit and storage refusals through unchanged", async () => {
		for (const refusal of [
			new VoiceNoteRequestError(429, "limit"),
			new VoiceNoteRequestError(413, "storage"),
		]) {
			const { store } = fakeStore(refusal);
			expect(
				await status(
					transcribeAssistantVoiceNote({
						bytes: ogg(),
						claimedSeconds: 5,
						transcriber: async () => ({ text: "x" }),
						store,
					}),
				),
			).toBe(refusal.status);
		}
	});

	test("provider failure is a 502 and still releases the reservation", async () => {
		const { store, events } = fakeStore();
		expect(
			await status(
				transcribeAssistantVoiceNote({
					bytes: ogg(),
					claimedSeconds: 5,
					transcriber: async () => {
						throw new Error("upstream 500 with secret details");
					},
					store,
				}),
			),
		).toBe(502);
		expect(events).toEqual(["reserve:2048:ogg", "release:note-1:failed"]);
	});

	test("rejects silence and audio the provider measures past two minutes", async () => {
		for (const result of [
			{ text: "   " },
			{ text: "long note", durationSeconds: 150 },
		]) {
			const { store, events } = fakeStore();
			expect(
				await status(
					transcribeAssistantVoiceNote({
						bytes: ogg(),
						claimedSeconds: 20,
						transcriber: async () => result,
						store,
					}),
				),
			).toBe(400);
			expect(events.at(-1)).toBe("release:note-1:failed");
		}
	});
});
