"use client";
import {
	formatVoiceNoteSeconds,
	VOICE_NOTE_MAX_BYTES,
	VOICE_NOTE_MAX_SECONDS,
} from "@school-clerk/ai/contracts/voice-notes";
import { Button } from "@school-clerk/ui/button";
import { cn } from "@school-clerk/ui/cn";
import { Check, Loader2, Mic, Upload, X } from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import type { useAssistantController } from "./use-assistant-controller";

/** Audio the composer accepts for upload; the server re-checks the real container. */
export const VOICE_NOTE_ACCEPT =
	".m4a,.mp3,.ogg,.oga,.opus,.webm,.wav,.flac,.aac,audio/*";
export const isVoiceNoteFile = (file: File) =>
	file.type.startsWith("audio/") ||
	/\.(m4a|mp3|ogg|oga|opus|webm|wav|flac)$/i.test(file.name);

const LEVEL_BARS = 24;
const RECORDER_TYPES = [
	"audio/webm;codecs=opus",
	"audio/mp4",
	"audio/ogg;codecs=opus",
	"audio/webm",
];

type Phase = "idle" | "requesting" | "recording" | "transcribing";
type Notice =
	| { kind: "voice"; seconds: number; autoStopped: boolean }
	| {
			kind: "error";
			message: string;
			/** Offer an audio upload when the browser can't record. */
			upload?: boolean;
			retry?: boolean;
	  };

type Take = { blob: Blob; seconds: number | null; name: string };

function recorderSupport() {
	if (typeof window === "undefined") return false;
	return (
		!!navigator.mediaDevices?.getUserMedia &&
		typeof window.MediaRecorder !== "undefined"
	);
}

function extensionFor(type: string) {
	if (type.includes("mp4")) return "m4a";
	if (type.includes("ogg")) return "ogg";
	return "webm";
}

/** Read an uploaded file's duration; null when the browser can't tell (e.g. some WebM). */
function audioDuration(file: File) {
	return new Promise<number | null>((resolve) => {
		const url = URL.createObjectURL(file);
		const audio = new Audio();
		const done = (value: number | null) => {
			URL.revokeObjectURL(url);
			resolve(value);
		};
		audio.preload = "metadata";
		audio.onloadedmetadata = () =>
			done(Number.isFinite(audio.duration) ? audio.duration : null);
		audio.onerror = () => done(null);
		setTimeout(() => done(null), 4000);
		audio.src = url;
	});
}

export function useAssistantVoiceNote(
	c: ReturnType<typeof useAssistantController>,
	onTranscript: (text: string) => void,
) {
	const [phase, setPhase] = useState<Phase>("idle");
	const [seconds, setSeconds] = useState(0);
	const [levels, setLevels] = useState<number[]>(() =>
		Array(LEVEL_BARS).fill(0),
	);
	const [notice, setNotice] = useState<Notice | null>(null);
	const live = useRef<{
		recorder: MediaRecorder;
		stream: MediaStream;
		audio: AudioContext | null;
		timer: ReturnType<typeof setInterval>;
		chunks: Blob[];
		startedAt: number;
		discard: boolean;
	} | null>(null);
	const request = useRef<AbortController | null>(null);
	const lastTake = useRef<Take | null>(null);
	const fileInput = useRef<HTMLInputElement>(null);
	const transcriptSink = useRef(onTranscript);
	transcriptSink.current = onTranscript;

	const release = useCallback(() => {
		const current = live.current;
		if (!current) return;
		clearInterval(current.timer);
		for (const track of current.stream.getTracks()) track.stop();
		void current.audio?.close().catch(() => undefined);
		live.current = null;
		setLevels(Array(LEVEL_BARS).fill(0));
	}, []);

	useEffect(
		() => () => {
			if (live.current) live.current.discard = true;
			if (live.current?.recorder.state === "recording")
				live.current.recorder.stop();
			release();
			request.current?.abort();
		},
		[release],
	);

	const transcribe = useCallback(
		async (take: Take, autoStopped = false) => {
			lastTake.current = take;
			setPhase("transcribing");
			setNotice(null);
			const controller = new AbortController();
			request.current = controller;
			try {
				if (take.blob.size > VOICE_NOTE_MAX_BYTES)
					throw new Error(
						"Voice notes can be up to 5 MB. Record a shorter note.",
					);
				const conversationId =
					c.state.conversationId ?? (await c.api.assistant.create.mutate()).id;
				c.state.set({ conversationId });
				const form = new FormData();
				form.set("conversationId", conversationId);
				form.set(
					"audio",
					new File([take.blob], take.name, { type: take.blob.type }),
				);
				if (take.seconds != null)
					form.set("durationSeconds", take.seconds.toFixed(2));
				const response = await fetch("/api/assistant/transcriptions", {
					method: "POST",
					body: form,
					signal: controller.signal,
				});
				const data = (await response.json().catch(() => ({}))) as {
					text?: string;
					durationSeconds?: number | null;
					error?: string;
				};
				if (!response.ok || !data.text)
					throw Object.assign(
						new Error(data.error ?? "We couldn't read that voice note."),
						{ retry: response.status >= 500 || response.status === 0 },
					);
				transcriptSink.current(data.text);
				lastTake.current = null;
				setNotice({
					kind: "voice",
					seconds: data.durationSeconds ?? take.seconds ?? 0,
					autoStopped,
				});
			} catch (error) {
				if (controller.signal.aborted) return;
				setNotice({
					kind: "error",
					message:
						error instanceof Error
							? error.message
							: "We couldn't read that voice note.",
					retry: !!(error as { retry?: boolean }).retry,
				});
			} finally {
				if (request.current === controller) request.current = null;
				setPhase("idle");
			}
		},
		[c],
	);

	const stop = useCallback(
		(autoStopped = false) => {
			const current = live.current;
			if (!current || current.recorder.state !== "recording") return;
			current.recorder.onstop = () => {
				const elapsed = (performance.now() - current.startedAt) / 1000;
				const type = current.recorder.mimeType || current.chunks[0]?.type || "";
				const blob = new Blob(current.chunks, { type });
				release();
				if (current.discard) {
					setPhase("idle");
					return;
				}
				void transcribe(
					{
						blob,
						seconds: Math.min(elapsed, VOICE_NOTE_MAX_SECONDS),
						name: `voice-note.${extensionFor(type)}`,
					},
					autoStopped,
				);
			};
			current.recorder.stop();
		},
		[release, transcribe],
	);

	const start = useCallback(async () => {
		if (phase !== "idle" || c.busy) return;
		setNotice(null);
		if (!recorderSupport()) {
			setNotice({
				kind: "error",
				message:
					"This browser can't record audio. Upload a voice note instead.",
				upload: true,
			});
			return;
		}
		setPhase("requesting");
		let stream: MediaStream;
		try {
			stream = await navigator.mediaDevices.getUserMedia({
				audio: { echoCancellation: true, noiseSuppression: true },
			});
		} catch (error) {
			const name = error instanceof DOMException ? error.name : "";
			setPhase("idle");
			setNotice({
				kind: "error",
				upload: true,
				message:
					name === "NotAllowedError" || name === "SecurityError"
						? "Microphone access is blocked. Allow it in your browser's site settings, or upload a voice note."
						: name === "NotFoundError"
							? "No microphone was found. Connect one, or upload a voice note."
							: "The microphone couldn't start. Try again, or upload a voice note.",
			});
			return;
		}
		const mimeType = RECORDER_TYPES.find((type) =>
			MediaRecorder.isTypeSupported(type),
		);
		let recorder: MediaRecorder;
		try {
			recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
		} catch {
			for (const track of stream.getTracks()) track.stop();
			setPhase("idle");
			setNotice({
				kind: "error",
				message:
					"This browser can't record audio. Upload a voice note instead.",
				upload: true,
			});
			return;
		}
		let audio: AudioContext | null = null;
		let analyser: AnalyserNode | null = null;
		try {
			audio = new AudioContext();
			analyser = audio.createAnalyser();
			analyser.fftSize = 64;
			audio.createMediaStreamSource(stream).connect(analyser);
		} catch {
			audio = null;
			analyser = null;
		}
		const samples = new Uint8Array(analyser?.frequencyBinCount ?? 0);
		const chunks: Blob[] = [];
		recorder.ondataavailable = (event) => {
			if (event.data.size) chunks.push(event.data);
		};
		const startedAt = performance.now();
		// Intervals keep ticking where requestAnimationFrame is throttled.
		const timer = setInterval(() => {
			const elapsed = (performance.now() - startedAt) / 1000;
			setSeconds(elapsed);
			if (analyser) {
				analyser.getByteTimeDomainData(samples);
				let peak = 0;
				for (const value of samples)
					peak = Math.max(peak, Math.abs(value - 128));
				setLevels((prev) => [...prev.slice(1), Math.min(1, peak / 64)]);
			}
			if (elapsed >= VOICE_NOTE_MAX_SECONDS) stop(true);
		}, 100);
		live.current = {
			recorder,
			stream,
			audio,
			timer,
			chunks,
			startedAt,
			discard: false,
		};
		setSeconds(0);
		recorder.start(250);
		setPhase("recording");
	}, [c.busy, phase, stop]);

	const cancel = useCallback(() => {
		if (live.current) {
			live.current.discard = true;
			if (live.current.recorder.state === "recording")
				live.current.recorder.stop();
			else release();
		}
		request.current?.abort();
		setPhase("idle");
	}, [release]);

	const upload = useCallback(
		async (file: File) => {
			if (phase !== "idle" || c.busy) return;
			setNotice(null);
			if (file.size > VOICE_NOTE_MAX_BYTES) {
				setNotice({
					kind: "error",
					message: "Voice notes can be up to 5 MB. Choose a shorter recording.",
				});
				return;
			}
			const seconds = await audioDuration(file);
			if (seconds != null && seconds > VOICE_NOTE_MAX_SECONDS + 1) {
				setNotice({
					kind: "error",
					message: `That recording is ${formatVoiceNoteSeconds(seconds)}. Voice notes can be up to 2 minutes.`,
				});
				return;
			}
			await transcribe({ blob: file, seconds, name: file.name.slice(0, 80) });
		},
		[c.busy, phase, transcribe],
	);

	const retry = useCallback(() => {
		if (lastTake.current) void transcribe(lastTake.current);
	}, [transcribe]);

	return {
		phase,
		seconds,
		levels,
		notice,
		fileInput,
		start,
		stop,
		cancel,
		upload,
		retry,
		dismiss: () => setNotice(null),
	};
}

export type AssistantVoiceNoteState = ReturnType<typeof useAssistantVoiceNote>;

/** Mic button that sits beside Send. */
export function VoiceNoteButton({
	voice,
	disabled,
}: {
	voice: AssistantVoiceNoteState;
	disabled?: boolean;
}) {
	return (
		<>
			<input
				ref={voice.fileInput}
				type="file"
				accept={VOICE_NOTE_ACCEPT}
				className="sr-only"
				tabIndex={-1}
				aria-label="Upload a voice note"
				onChange={(event) => {
					const file = event.target.files?.[0];
					event.target.value = "";
					if (file) void voice.upload(file);
				}}
			/>
			<Button
				type="button"
				size="icon"
				variant="ghost"
				aria-label="Record a voice note"
				title="Record a voice note"
				disabled={disabled || voice.phase !== "idle"}
				onClick={() => void voice.start()}
			>
				{voice.phase === "requesting" ? (
					<Loader2 className="size-4 animate-spin" />
				) : (
					<Mic className="size-4" />
				)}
			</Button>
		</>
	);
}

/** While recording or transcribing, the composer's action row becomes this bar. */
export function VoiceNoteBar({
	voice,
	children,
}: {
	voice: AssistantVoiceNoteState;
	children: ReactNode;
}) {
	if (voice.phase === "recording")
		return (
			<div
				className="mt-2 flex items-center gap-2 rounded-md bg-muted/60 px-2 py-1"
				data-voice-recording
			>
				<span
					aria-hidden
					className="size-2.5 shrink-0 rounded-full bg-destructive motion-safe:animate-pulse"
				/>
				<span className="sr-only">Recording</span>
				<div
					aria-hidden
					className="flex h-6 min-w-0 flex-1 items-center gap-[3px]"
				>
					{voice.levels.map((level, index) => (
						<span
							// biome-ignore lint/suspicious/noArrayIndexKey: fixed-length meter
							key={index}
							className="w-[3px] shrink-0 rounded-full bg-foreground/60"
							style={{ height: `${Math.max(12, level * 100)}%` }}
						/>
					))}
				</div>
				<span
					className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground"
					aria-live="off"
				>
					{formatVoiceNoteSeconds(voice.seconds)} /{" "}
					{formatVoiceNoteSeconds(VOICE_NOTE_MAX_SECONDS)}
				</span>
				<Button
					type="button"
					size="icon"
					variant="ghost"
					aria-label="Discard recording"
					onClick={voice.cancel}
				>
					<X className="size-4" />
				</Button>
				<Button
					type="button"
					size="icon"
					aria-label="Finish recording and transcribe"
					onClick={() => voice.stop()}
				>
					<Check className="size-4" />
				</Button>
			</div>
		);
	if (voice.phase === "transcribing")
		return (
			<output className="mt-2 flex items-center gap-2 rounded-md bg-muted/60 px-3 py-1">
				<Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" />
				<span className="flex-1 text-sm text-muted-foreground">
					Transcribing your voice note…
				</span>
				<Button type="button" size="sm" variant="ghost" onClick={voice.cancel}>
					Cancel
				</Button>
			</output>
		);
	return <>{children}</>;
}

/** Source chip or error above the textarea. */
export function VoiceNoteNotice({ voice }: { voice: AssistantVoiceNoteState }) {
	const { notice } = voice;
	if (!notice) return null;
	if (notice.kind === "voice")
		return (
			<div className="mb-1 flex items-center gap-1 text-xs text-muted-foreground">
				<span className="flex items-center gap-1 rounded border px-2 py-0.5">
					<Mic className="size-3" />
					From voice note · {formatVoiceNoteSeconds(notice.seconds)}
					{notice.autoStopped && " · stopped at 2:00"}
				</span>
				<span>Check the text, then send.</span>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					className="size-6"
					aria-label="Dismiss voice note label"
					onClick={voice.dismiss}
				>
					<X className="size-3" />
				</Button>
			</div>
		);
	return (
		<div
			role="alert"
			className={cn(
				"mb-1 flex flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-2 py-1 text-xs",
			)}
		>
			<span className="min-w-0 flex-1">{notice.message}</span>
			{notice.retry && (
				<Button type="button" size="sm" variant="outline" onClick={voice.retry}>
					Try again
				</Button>
			)}
			{notice.upload && (
				<Button
					type="button"
					size="sm"
					variant="outline"
					onClick={() => voice.fileInput.current?.click()}
				>
					<Upload className="mr-1 size-3" />
					Upload voice note
				</Button>
			)}
			<Button
				type="button"
				variant="ghost"
				size="icon"
				className="size-6"
				aria-label="Dismiss"
				onClick={voice.dismiss}
			>
				<X className="size-3" />
			</Button>
		</div>
	);
}
