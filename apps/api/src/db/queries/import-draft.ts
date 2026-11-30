import type { TRPCContext } from "@api/trpc/init";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { requireFinanceWriteAccess } from "./finance";

/**
 * Import Center drafts saved per school and user, so a review can be resumed
 * on another device. The browser keeps its own copy; the newer one wins.
 * One open draft per user: saving a new one retires the previous draft.
 */

const draftLimitBytes = 5_000_000;

export const saveImportDraftSchema = z.object({
	id: z.string().uuid(),
	name: z.string().trim().min(1).max(160),
	payload: z.record(z.string(), z.unknown()),
});

export const discardImportDraftSchema = z.object({ id: z.string().uuid() });

function owner(ctx: TRPCContext) {
	requireFinanceWriteAccess(ctx);
	const schoolProfileId = ctx.profile.schoolId;
	const userId = ctx.currentUser?.id;
	if (!schoolProfileId || !userId)
		throw new TRPCError({ code: "UNAUTHORIZED" });
	return { schoolProfileId, userId };
}

export async function getImportDraft(ctx: TRPCContext) {
	const { schoolProfileId, userId } = owner(ctx);
	const draft = await ctx.db.importDraft.findFirst({
		where: { schoolProfileId, userId, deletedAt: null },
		orderBy: { updatedAt: "desc" },
		select: { id: true, payload: true, updatedAt: true },
	});
	return draft ?? null;
}

export async function saveImportDraft(
	ctx: TRPCContext,
	input: z.infer<typeof saveImportDraftSchema>,
) {
	const { schoolProfileId, userId } = owner(ctx);
	if (JSON.stringify(input.payload).length > draftLimitBytes)
		throw new TRPCError({
			code: "PAYLOAD_TOO_LARGE",
			message: "This draft is too large to save to your account.",
		});
	if (input.payload.id !== input.id)
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "The draft id does not match its contents.",
		});
	return ctx.db.$transaction(async (tx) => {
		const existing = await tx.importDraft.findUnique({
			where: { id: input.id },
			select: { schoolProfileId: true, userId: true, deletedAt: true },
		});
		if (
			existing &&
			(existing.schoolProfileId !== schoolProfileId ||
				existing.userId !== userId)
		)
			throw new TRPCError({ code: "FORBIDDEN" });
		if (existing?.deletedAt)
			throw new TRPCError({
				code: "CONFLICT",
				message: "This draft was discarded.",
			});
		const payload = input.payload as object;
		await tx.importDraft.upsert({
			where: { id: input.id },
			create: {
				id: input.id,
				schoolProfileId,
				userId,
				name: input.name,
				payload,
			},
			update: { name: input.name, payload },
		});
		await tx.importDraft.updateMany({
			where: {
				schoolProfileId,
				userId,
				deletedAt: null,
				id: { not: input.id },
			},
			data: { deletedAt: new Date() },
		});
		return { id: input.id, savedAt: new Date() };
	});
}

export async function discardImportDraft(
	ctx: TRPCContext,
	input: z.infer<typeof discardImportDraftSchema>,
) {
	const { schoolProfileId, userId } = owner(ctx);
	await ctx.db.importDraft.updateMany({
		where: { id: input.id, schoolProfileId, userId, deletedAt: null },
		data: { deletedAt: new Date() },
	});
	return { success: true };
}
