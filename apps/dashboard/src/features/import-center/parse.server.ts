import { readXlsxWorkbook } from "@school-clerk/assessment-workbooks/server";
import Papa from "papaparse";
import {
	IMPORT_FILE_LIMIT,
	type Category,
	type ImportFile,
	type ImportRow,
} from "./model";

type RecordCells = { line: number; cells: string[] };
type Tab = { name: string; records: RecordCells[] };
const maxColumns = 40;
const maxRows = 1_000;
const headerKey = (value: string) =>
	value
		.normalize("NFKC")
		.toLowerCase()
		.trim()
		.replace(/[\s_-]+/g, " ");

const aliases = {
	id: ["record id"],
	student: ["student name", "student", "pupil name", "learner"],
	staff: [
		"staff name",
		"staff",
		"teacher name",
		"employee name",
		"teacher",
		"payee",
	],
	name: ["name", "full name", "counterparty name", "description"],
	classroom: ["classroom", "class", "grade"],
	amount: [
		"amount ngn",
		"amount",
		"amount paid",
		"salary amount",
		"fee amount",
	],
	type: ["fee type", "payment type", "type", "category", "purpose"],
	date: ["transaction date", "payment date", "paid on", "date"],
	recorded: ["date recorded", "recorded date", "recorded on", "entry date"],
	fee: ["fee period", "fee term", "fee for term", "paid for term"],
	collection: ["collection term", "collected in term", "collected in"],
	status: ["payment status", "salary status", "status"],
	reference: ["bank reference", "transfer reference", "reference"],
	dependency: ["linked record id", "depends on"],
	review: ["review status"],
	note: ["source note", "note", "notes"],
} satisfies Record<string, string[]>;
type Field = keyof typeof aliases;
export type HeaderSuggestion = (
	headers: string[],
) => Promise<Partial<Record<Field, number>>>;

const paymentTypes: Record<string, NonNullable<ImportRow["type"]>> = {
	"school fee": "SCHOOL_FEE",
	"term fee": "SCHOOL_FEE",
	"school fees": "SCHOOL_FEE",
	tuition: "SCHOOL_FEE",
	"tuition fee": "SCHOOL_FEE",
	"entrance form": "ENTRANCE_FORM",
	"admission form": "ENTRANCE_FORM",
	"admission forms": "ENTRANCE_FORM",
	"entrance fee": "ENTRANCE_FORM",
	form: "ENTRANCE_FORM",
	forms: "ENTRANCE_FORM",
	"form fee": "ENTRANCE_FORM",
	"admission fee": "ENTRANCE_FORM",
	"registration fee": "ENTRANCE_FORM",
	book: "BOOK",
	books: "BOOK",
	uniform: "UNIFORM",
	uniforms: "UNIFORM",
	wage: "WAGE",
	wages: "WAGE",
	salary: "WAGE",
	payroll: "WAGE",
};

function dateValue(value: string) {
	if (!/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value)) return null;
	const short = value.slice(0, 10);
	const date = new Date(`${short}T00:00:00Z`);
	return Number.isFinite(date.getTime()) &&
		date.toISOString().slice(0, 10) === short
		? short
		: null;
}

function cellText(value: unknown): string {
	if (value instanceof Date)
		return Number.isFinite(value.getTime())
			? value.toISOString().slice(0, 10)
			: "";
	if (typeof value === "string" || typeof value === "number")
		return String(value).trim().slice(0, 1_000);
	if (
		value &&
		typeof value === "object" &&
		"richText" in value &&
		Array.isArray(value.richText)
	) {
		return value.richText
			.map((item) => (typeof item.text === "string" ? item.text : ""))
			.join("")
			.trim()
			.slice(0, 1_000);
	}
	return "";
}

async function readTabs(name: string, bytes: Uint8Array): Promise<Tab[]> {
	if (/\.csv$/i.test(name)) {
		const input = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		const parsed = Papa.parse<string[]>(input, { preview: maxRows + 2 });
		if (parsed.errors.some((error) => error.code !== "UndetectableDelimiter"))
			throw new Error("Check the CSV separators and quotes.");
		return [
			{
				name: "CSV",
				records: parsed.data.map((cells, index) => ({
					line: index + 1,
					cells: cells.map(cellText),
				})),
			},
		];
	}
	if (!/\.xlsx$/i.test(name))
		throw new Error("Choose a CSV or Excel .xlsx file.");
	const workbook = await readXlsxWorkbook(bytes, { normalizeNamespace: true });
	if (workbook.worksheets.length > 20)
		throw new Error("The workbook contains more than 20 sheets.");
	return workbook.worksheets.flatMap((sheet) => {
		if (
			sheet.name === "Review" &&
			sheet.getCell("A5").text === "Record type" &&
			sheet.getCell("D5").text === "Imported locally"
		)
			return [];
		const records: RecordCells[] = [];
		sheet.eachRow((row, line) => {
			if (row.cellCount > maxColumns || records.length > maxRows)
				throw new Error(
					"The workbook is too large. Use up to 1,000 records and 40 columns.",
				);
			records.push({
				line,
				cells: Array.from({ length: row.cellCount }, (_, index) =>
					cellText(row.getCell(index + 1).value),
				),
			});
		});
		return [{ name: sheet.name, records }];
	});
}

function getCategory(
	tab: string,
	key: (field: Field) => string,
	type: ImportRow["type"],
): Category {
	const sheet = headerKey(tab);
	if (sheet === "unmapped rows") return "Unmapped rows";
	if (sheet === "student payments") return "Student payments";
	if (
		["salary", "salaries", "payroll", "wages", "staff payments"].includes(sheet)
	)
		return "Salaries";
	if (key("amount")) {
		if (
			key("staff") ||
			type === "WAGE" ||
			/salary|salaries|payroll|wages|staff payments/.test(sheet)
		)
			return "Salaries";
		if (key("student") || (key("name") && type)) return "Student payments";
		return "Unmapped rows";
	}
	if (key("student") || (sheet === "students" && key("name")))
		return "Students";
	if (key("staff") || (sheet === "staff" && key("name"))) return "Staff";
	return "Unmapped rows";
}

export async function parseImportFile(
	name: string,
	bytes: Uint8Array,
	suggest?: HeaderSuggestion,
): Promise<ImportFile> {
	if (!bytes.byteLength || bytes.byteLength > IMPORT_FILE_LIMIT)
		throw new Error("Choose a file up to 2 MB.");
	const tabs = await readTabs(name, bytes);
	const rows: ImportRow[] = [];
	const ids = new Set<string>();
	let suggestionsRemaining = 1;
	for (const tab of tabs) {
		const [heading, ...records] = tab.records.filter((record) =>
			record.cells.some(Boolean),
		);
		if (!heading || !records.length) continue;
		if (
			heading.cells.length > maxColumns ||
			records.some((row) => row.cells.length > maxColumns) ||
			rows.length + records.length > maxRows
		)
			throw new Error("Use up to 1,000 records and 40 columns per file.");
		const normalized = heading.cells.map(headerKey);
		const columns = new Map<Field, number>();
		for (const [field, names] of Object.entries(aliases) as [
			Field,
			string[],
		][]) {
			const index = names
				.map((alias) => normalized.indexOf(alias))
				.find((index) => index >= 0);
			if (index !== undefined) columns.set(field, index);
		}
		if (
			suggest &&
			suggestionsRemaining &&
			!columns.has("student") &&
			!columns.has("staff") &&
			!columns.has("name")
		) {
			suggestionsRemaining--;
			for (const [field, index] of Object.entries(
				await suggest(heading.cells),
			) as [Field, number][]) {
				if (
					field in aliases &&
					!columns.has(field) &&
					Number.isInteger(index) &&
					index >= 0 &&
					index < normalized.length
				)
					columns.set(field, index);
			}
		}
		for (const record of records) {
			const value = (field: Field) =>
				record.cells[columns.get(field) ?? -1] ?? "";
			const type = paymentTypes[headerKey(value("type"))] ?? null;
			const category = getCategory(tab.name, value, type);
			const amount = Number(
				value("amount")
					.replace(/^(?:NGN|₦)\s*/i, "")
					.replace(/,/g, ""),
			);
			const id = value("id") || `${tab.name}:${record.line}`;
			if (ids.has(id))
				throw new Error("Record IDs must be unique across the workbook.");
			ids.add(id);
			const status = headerKey(value("status"));
			rows.push({
				id,
				lineNumber: rows.length + 1,
				category,
				name: value("student") || value("staff") || value("name"),
				amount:
					value("amount") &&
					Number.isFinite(amount) &&
					amount > 0 &&
					amount < 1e12 &&
					Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-4
						? amount
						: null,
				date: dateValue(value("date")),
				recordedDate: dateValue(value("recorded")),
				type: category === "Salaries" && !value("type") ? "WAGE" : type,
				payable:
					category === "Salaries" &&
					["unpaid", "payable", "owed", "pending"].includes(status),
				statusNeedsReview: Boolean(
					status &&
						(category === "Salaries"
							? !["paid", "unpaid", "payable", "owed", "pending"].includes(
									status,
								)
							: category === "Student payments" && status !== "paid"),
				),
				feeTerm: value("fee"),
				collectionTerm: value("collection"),
				bankReference: value("reference").slice(0, 160) || null,
				dependency: value("dependency") || null,
				classroom: value("classroom"),
				statusHint: value("review"),
				source: {
					sheet: tab.name,
					line: record.line,
					note: value("note"),
					fields: record.cells.flatMap((contents, index) =>
						contents
							? [
									[
										heading.cells[index] || `Column ${index + 1}`,
										contents.slice(0, 400),
										index + 1,
									],
								]
							: [],
					),
				},
			});
		}
	}
	if (!rows.length)
		throw new Error("This file has no records below its column headers.");
	return { name: name.slice(0, 160), rows };
}
