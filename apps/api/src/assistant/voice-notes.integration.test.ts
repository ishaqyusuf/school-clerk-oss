import { expect, test } from "bun:test";
import { prisma } from "@school-clerk/db";
import { createConversation } from "@school-clerk/db/assistant";
import type { TRPCContext } from "../trpc/init";
import { resolveAssistantActor } from "./actor";
import {
	assistantVoiceNoteStore,
	transcribeAssistantVoiceNote,
	VoiceNoteRequestError,
} from "./voice-notes";

const enabled = process.env.ASSISTANT_DB_TEST === "1";

const ogg = (size = 4096) => {
	const bytes = new Uint8Array(size);
	bytes.set([0x4f, 0x67, 0x67, 0x53]);
	return bytes;
};

test.skipIf(!enabled)(
	"local database: voice notes keep no audio and respect usage and storage limits",
	async () => {
		const host = new URL(required(process.env.DATABASE_URL)).hostname;
		if (!["localhost", "127.0.0.1", "::1"].includes(host))
			throw new Error("Assistant integration tests require a local database");
		const prefix = `assistant-voice-${crypto.randomUUID()}`;
		const account = await prisma.saasAccount.create({
			data: { name: prefix, email: `${prefix}@example.invalid` },
		});
		const school = await prisma.schoolProfile.create({
			data: {
				name: prefix,
				slug: prefix,
				subDomain: prefix,
				accountId: account.id,
			},
		});
		const schoolId = school.id;
		const user = await prisma.user.create({
			data: {
				name: "QA Clerk",
				email: `${prefix}@example.invalid`,
				role: "Admin",
				saasAccountId: account.id,
			},
		});
		try {
			await prisma.schoolModuleConfiguration.create({
				data: {
					schoolProfileId: schoolId,
					version: 1,
					enabledModules: ["AI_ASSISTANT"],
					entitledModules: ["AI_ASSISTANT"],
				},
			});
			await prisma.schoolAssistantConfig.create({
				data: {
					schoolProfileId: schoolId,
					enabled: true,
					dailyRequestLimit: 2,
				},
			});
			const login = await prisma.session.create({
				data: {
					userId: user.id,
					token: crypto.randomUUID(),
					expiresAt: new Date(Date.now() + 600_000),
				},
			});
			const ctx = {
				db: prisma,
				currentUser: {
					id: user.id,
					role: "Admin",
					name: "QA Clerk",
					email: user.email,
				},
				profile: { schoolId, authSessionId: login.id },
			} as TRPCContext;
			const actor = await resolveAssistantActor(ctx);
			const chat = await createConversation(prisma, actor);
			const store = assistantVoiceNoteStore(prisma, actor, chat.id);
			const transcribe = (
				bytes: Uint8Array,
				text = "Aisha's mother paid 3,000",
			) =>
				transcribeAssistantVoiceNote({
					bytes,
					claimedSeconds: 8,
					transcriber: async () => {
						// While the provider reads, the reservation holds the size but no bytes.
						const live = await prisma.assistantAttachment.findFirstOrThrow({
							where: { schoolProfileId: schoolId, status: "transcribing" },
							select: { size: true, bytes: true, deletedAt: true },
						});
						expect(live.size).toBe(bytes.length);
						expect(live.bytes).toBeNull();
						expect(live.deletedAt).toBeNull();
						return { text };
					},
					store,
				});
			const statusOf = async (promise: Promise<unknown>) =>
				promise.then(
					() => 200,
					(error) =>
						error instanceof VoiceNoteRequestError ? error.status : 0,
				);

			// 1. Storage: 19.99 MB of active attachments leaves no room for a 4 KB note.
			const filler = await prisma.assistantAttachment.create({
				data: {
					schoolProfileId: schoolId,
					userId: user.id,
					conversationId: chat.id,
					name: "filler.txt",
					mediaType: "text/plain",
					size: 20 * 1024 * 1024 - 1024,
				},
			});
			expect(await statusOf(transcribe(ogg()))).toBe(413);
			await prisma.assistantAttachment.delete({ where: { id: filler.id } });

			// 2. Success: the usage row is released with no bytes and no size.
			expect((await transcribe(ogg())).text).toBe("Aisha's mother paid 3,000");
			const rows = await prisma.assistantAttachment.findMany({
				where: {
					schoolProfileId: schoolId,
					mediaType: { startsWith: "audio/" },
					deletedAt: { not: null },
				},
				select: { status: true, size: true, bytes: true, deletedAt: true },
			});
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				status: "transcribed",
				size: 0,
				bytes: null,
			});
			expect(rows[0]?.deletedAt).not.toBeNull();

			// 3. Daily limit 2: one more note is allowed, the third is refused.
			expect(await statusOf(transcribe(ogg()))).toBe(200);
			expect(await statusOf(transcribe(ogg()))).toBe(429);

			// 4. Another user's conversation is unavailable.
			const other = assistantVoiceNoteStore(
				prisma,
				{ ...actor, userId: crypto.randomUUID() },
				chat.id,
			);
			expect(
				await statusOf(
					transcribeAssistantVoiceNote({
						bytes: ogg(),
						claimedSeconds: 5,
						transcriber: async () => ({ text: "x" }),
						store: other,
					}),
				),
			).toBe(404);
		} finally {
			await prisma.$transaction(async (tx) => {
				const where = { schoolProfileId: schoolId };
				await tx.assistantAttachment.deleteMany({
					where: { ...where, deletedAt: undefined },
				});
				await tx.assistantUsageReservation.deleteMany({ where });
				await tx.assistantConversation.deleteMany({ where });
				await tx.schoolAssistantConfig.deleteMany({ where });
				await tx.schoolModuleConfiguration.deleteMany({ where });
				await tx.session.deleteMany({ where: { userId: user.id } });
				await tx.schoolProfile.delete({ where: { id: schoolId } });
				await tx.user.delete({ where: { id: user.id } });
				await tx.saasAccount.delete({ where: { id: account.id } });
			});
		}
	},
	60_000,
);

function required<T>(value: T | null | undefined): T {
	if (value == null) throw new Error("Missing test fixture");
	return value;
}
