import { describe, expect, test } from "bun:test";
import { getImportDraft, saveImportDraft } from "./import-draft";

const draftId = "8f1d2c3b-4a5e-4f60-9a7b-1c2d3e4f5a6b";

function context(db: Record<string, unknown>, userId = "user-1") {
	return {
		db,
		profile: { schoolId: "school-1" },
		currentUser: { id: userId, role: "Admin" },
	} as any;
}

function store() {
	const rows = new Map<string, any>();
	const retired: any[] = [];
	const importDraft = {
		findUnique: async ({ where }: any) => rows.get(where.id) ?? null,
		findFirst: async ({ where }: any) =>
			[...rows.values()].find(
				(row) =>
					row.schoolProfileId === where.schoolProfileId &&
					row.userId === where.userId &&
					!row.deletedAt,
			) ?? null,
		upsert: async ({ where, create, update }: any) => {
			const row = rows.get(where.id);
			rows.set(where.id, row ? { ...row, ...update } : { ...create });
		},
		updateMany: async (args: any) => {
			retired.push(args);
			return { count: 0 };
		},
	};
	const db: any = { importDraft };
	db.$transaction = async (callback: any) => callback(db);
	return { db, rows, retired };
}

describe("import drafts", () => {
	test("saves one open draft per user and reads it back", async () => {
		const { db, retired } = store();
		await saveImportDraft(context(db), {
			id: draftId,
			name: "workbook.xlsx",
			payload: { id: draftId, rows: [] },
		});
		expect(retired[0].where).toMatchObject({
			schoolProfileId: "school-1",
			userId: "user-1",
			id: { not: draftId },
		});
		const read = await getImportDraft(context(db));
		expect(read).toMatchObject({ payload: { id: draftId } });
	});

	test("refuses another user's draft", async () => {
		const { db } = store();
		await saveImportDraft(context(db), {
			id: draftId,
			name: "workbook.xlsx",
			payload: { id: draftId },
		});
		await expect(
			saveImportDraft(context(db, "user-2"), {
				id: draftId,
				name: "workbook.xlsx",
				payload: { id: draftId },
			}),
		).rejects.toThrow();
		expect(await getImportDraft(context(db, "user-2"))).toBeNull();
	});

	test("rejects a payload whose id does not match", async () => {
		const { db } = store();
		await expect(
			saveImportDraft(context(db), {
				id: draftId,
				name: "workbook.xlsx",
				payload: { id: "other" },
			}),
		).rejects.toThrow("does not match");
	});
});
