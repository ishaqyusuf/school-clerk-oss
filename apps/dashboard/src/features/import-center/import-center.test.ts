import { expect, test } from "bun:test";
import {
	getPaymentGroups,
	type ImportDraft,
	reconcile,
	splitImportRow,
	splitStaffTitle,
	splitStudentName,
} from "./model";
import { parseImportFile } from "./parse.server";

const csv = (rows: string) => new TextEncoder().encode(rows.trim());

test("keeps the recorded date and historical obligation separate from the collection scope", async () => {
	const file = await parseImportFile(
		"fees.csv",
		csv(`
student_name,transaction_date,date_recorded,fee_type,amount_ngn,fee_period,collection_term,bank_reference
حمزة محمد,,2026-04-16,SCHOOL_FEE,3000,Previous term,,0123
`),
	);
	const draft: ImportDraft = {
		...file,
		id: "test",
		entry: "Assistant",
		decisions: {},
		jobs: {},
	};
	const terms = [
		{
			id: "current",
			title: "Second term",
			session: "2026",
			sessionId: "s-2026",
			draft: false,
		},
		{
			id: "previous",
			title: "First term",
			session: "2026",
			sessionId: "s-2026",
			draft: false,
		},
	];
	const [group] = getPaymentGroups(draft, terms, "current").groups.values();
	expect(group).toMatchObject({
		termId: "current",
		feeTermId: "previous",
		rows: [
			{ paymentDate: null, recordedDate: "2026-04-16", bankReference: "0123" },
		],
	});
	const id = file.rows[0]?.id;
	if (!id) throw new Error("Expected a parsed payment");
	draft.decisions[id] = { date: "2026-04-16", dateFromRecorded: true };
	const [confirmed] = getPaymentGroups(draft, terms, "current").groups.values();
	expect(confirmed?.rows[0]?.paymentDate).toBe("2026-04-16");
	expect(confirmed?.rows[0]?.sourceNote).toContain("explicitly confirmed");
});

test("holds linked payments until a profile is resolved and keeps unpaid salaries separate", async () => {
	const bytes = csv(`
record_id,student_name,staff_name,payment_type,amount,linked_record_id,payment_status
s1,Maryam Example,,,,,
p1,Maryam Example,,ENTRANCE_FORM,1000,s1,paid
w1,,Teacher Example,WAGE,5000,,unpaid
`);
	const file = await parseImportFile("mixed.csv", bytes);
	const draft: ImportDraft = {
		...file,
		id: "test",
		entry: "Import",
		decisions: {},
		jobs: {},
	};
	const terms = [
		{
			id: "current",
			title: "Current",
			session: "2026",
			sessionId: "s-2026",
			draft: false,
		},
	];
	const blocked = getPaymentGroups(draft, terms, "current");
	expect(blocked.scopes.get("p1")?.problem).toContain("linked profile");
	expect([...blocked.groups.values()][0]?.rows[0]?.paymentStatus).toBe(
		"UNPAID",
	);
	draft.decisions.s1 = { profileCreated: "verified-profile" };
	const linked = getPaymentGroups(draft, terms, "current");
	expect(linked.scopes.get("p1")?.problem).toBeUndefined();
	expect(
		[...linked.groups.values()].find((group) => group.mode === "STUDENT")
			?.rows[0]?.counterpartyId,
	).toBe("verified-profile");
});

test("preserves a bad date and an ambiguous status as review evidence", async () => {
	const file = await parseImportFile(
		"salary.csv",
		csv(`
staff name,date,amount,category,status
Teacher Example,2026-02-30,1000,wages,pending confirmation
`),
	);
	expect(file.rows[0]).toMatchObject({
		date: null,
		payable: false,
		statusNeedsReview: true,
		category: "Salaries",
	});
	expect(file.rows[0]?.source.fields).toContainEqual(["date", "2026-02-30", 2]);
});

test("recognizes admission form fee types", async () => {
	const file = await parseImportFile(
		"forms.csv",
		csv(`
student name,fee type,amount,payment date
Learner One,Admission form,1000,2026-05-02
Learner Two,Form,1000,2026-05-02
`),
	);
	expect(file.rows.map((row) => row.type)).toEqual([
		"ENTRANCE_FORM",
		"ENTRANCE_FORM",
	]);
});

test("keeps Arabic compound names together when splitting a student name", () => {
	expect(splitStudentName("عبد السلام إسماعيل")).toEqual({
		name: "عبد السلام",
		surname: "إسماعيل",
	});
	expect(splitStudentName("أمة الله مفتاح")).toEqual({
		name: "أمة الله",
		surname: "مفتاح",
	});
	expect(splitStudentName("صلاح الدين")).toEqual({
		name: "صلاح الدين",
		surname: "",
	});
	expect(splitStudentName("محمد ناصر عبد القادر")).toEqual({
		name: "محمد",
		surname: "ناصر عبد القادر",
	});
});

test("moves a leading title out of a staff name", () => {
	expect(splitStaffTitle("أ. محمد")).toEqual({ title: "أ.", name: "محمد" });
	expect(splitStaffTitle("Mallam Musa Ali")).toEqual({
		title: "Mallam",
		name: "Musa Ali",
	});
	expect(splitStaffTitle("Ishaq Yusuf")).toEqual({
		title: "",
		name: "Ishaq Yusuf",
	});
});

test("splits a family receipt into rows that add up to it", async () => {
	const file = await parseImportFile(
		"family.csv",
		csv(`
student name,fee type,amount,payment date
عبد القيوم عبد الغني وأخواه,Tuition,9000,2026-07-18
`),
	);
	const draft: ImportDraft = {
		...file,
		id: "d",
		entry: "Import",
		decisions: {},
		jobs: {},
	};
	const source = draft.rows[0];
	if (!source) throw new Error("missing row");
	const next = splitImportRow(
		draft,
		source,
		[
			{ name: "عبد القيوم عبد الغني", amount: 3000 },
			{ name: "أخ أول", amount: 3000 },
			{ name: "أخ ثان", amount: 3000 },
		],
		"SCHOOL_FEE",
	);
	expect(next.rows).toHaveLength(4);
	expect(next.decisions[source.id]?.skipped).toBe(true);
	const parts = next.rows.slice(1);
	expect(parts.map((row) => row.amount)).toEqual([3000, 3000, 3000]);
	expect(new Set(next.rows.map((row) => row.lineNumber)).size).toBe(4);
	expect(parts[0]).toMatchObject({
		category: "Student payments",
		date: "2026-07-18",
		type: "SCHOOL_FEE",
	});
});

test("totals money by collection term without counting skipped rows", async () => {
	const file = await parseImportFile(
		"mix.csv",
		csv(`
record id,student name,staff name,fee type,amount,collection term
A,Learner One,,Tuition,3000,T1
B,Learner Two,,Tuition,2000,T1
C,,Teacher One,Salary,5000,T1
D,Learner Three,,Tuition,4000,T2
`),
	);
	const draft: ImportDraft = {
		...file,
		id: "d",
		entry: "Import",
		decisions: { B: { skipped: true } },
		jobs: {},
	};
	const totals = reconcile(
		draft,
		(row) => row.collectionTerm,
		(row) => (row.id === "A" ? "Imported" : "Ready"),
	);
	expect(totals).toEqual([
		{
			term: "T1",
			kind: "Payments",
			file: 3000,
			ready: 0,
			imported: 3000,
			open: 0,
		},
		{
			term: "T1",
			kind: "Wages",
			file: 5000,
			ready: 5000,
			imported: 0,
			open: 0,
		},
		{
			term: "T2",
			kind: "Payments",
			file: 4000,
			ready: 4000,
			imported: 0,
			open: 0,
		},
	]);
});
