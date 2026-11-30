"use client";

import { Button } from "@school-clerk/ui/button";
import { Input } from "@school-clerk/ui/input";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { ChoiceSelect } from "./choice-select";
import type { ImportRow } from "./model";

const studentTypes = [
	{ value: "SCHOOL_FEE", label: "School fee" },
	{ value: "ENTRANCE_FORM", label: "Admission form" },
	{ value: "BOOK", label: "Books" },
	{ value: "UNIFORM", label: "Uniform" },
];

type Part = { name: string; amount: string };

/**
 * Splits one receipt that covers several students (a family payment) into
 * a row per student. The parts must add up to the receipt; the original row
 * stays in the draft as skipped, so the source is still traceable.
 */
export function SplitRow({
	row,
	onSplit,
}: {
	row: ImportRow;
	onSplit: (
		parts: Array<{ name: string; amount: number }>,
		type: NonNullable<ImportRow["type"]>,
	) => void;
}) {
	const [open, setOpen] = useState(false);
	const [type, setType] = useState<string>(
		row.type && row.type !== "WAGE" ? row.type : "SCHOOL_FEE",
	);
	const [parts, setParts] = useState<Part[]>([
		{ name: "", amount: "" },
		{ name: "", amount: "" },
	]);
	const total = row.amount ?? 0;
	const amounts = parts.map((part) => Number(part.amount));
	const sum = amounts.reduce(
		(value, amount) => value + (Number.isFinite(amount) ? amount : 0),
		0,
	);
	const valid =
		total > 0 &&
		parts.length >= 2 &&
		parts.every(
			(part, index) => part.name.trim() && (amounts[index] ?? 0) > 0,
		) &&
		Math.round(sum * 100) === Math.round(total * 100);
	if (!open)
		return (
			<Button
				type="button"
				variant="outline"
				className="w-fit"
				disabled={!row.amount}
				onClick={() => setOpen(true)}
			>
				Split across students
			</Button>
		);
	const update = (index: number, change: Partial<Part>) =>
		setParts((previous) =>
			previous.map((part, current) =>
				current === index ? { ...part, ...change } : part,
			),
		);
	return (
		<section
			aria-label="Split receipt"
			className="grid gap-2 rounded-md border p-3"
		>
			<h4 className="font-medium text-sm">Split this receipt</h4>
			<p className="text-muted-foreground text-xs">
				One row per student. The amounts must add up to {total.toLocaleString()}
				.
			</p>
			<ChoiceSelect
				label="Payment type for every part"
				placeholder="Payment type"
				value={type}
				onValueChange={setType}
				options={studentTypes}
			/>
			{parts.map((part, index) => (
				<div
					// Parts have no identity beyond their position while being typed.
					// biome-ignore lint/suspicious/noArrayIndexKey: positional rows
					key={index}
					className="grid grid-cols-[minmax(0,1fr)_6.5rem_auto] gap-2"
				>
					<Input
						dir="auto"
						aria-label={`Student ${index + 1} name`}
						placeholder={`Student ${index + 1}`}
						value={part.name}
						onChange={(event) => update(index, { name: event.target.value })}
					/>
					<Input
						type="number"
						min="0.01"
						step="0.01"
						aria-label={`Student ${index + 1} amount`}
						placeholder="Amount"
						value={part.amount}
						onChange={(event) => update(index, { amount: event.target.value })}
					/>
					<Button
						type="button"
						variant="ghost"
						size="icon"
						aria-label={`Remove student ${index + 1}`}
						disabled={parts.length <= 2}
						onClick={() =>
							setParts((previous) =>
								previous.filter((_, current) => current !== index),
							)
						}
					>
						<Trash2 className="size-4" />
					</Button>
				</div>
			))}
			<div className="flex flex-wrap items-center justify-between gap-2">
				<Button
					type="button"
					variant="ghost"
					size="sm"
					disabled={parts.length >= 12}
					onClick={() =>
						setParts((previous) => previous.concat({ name: "", amount: "" }))
					}
				>
					<Plus className="size-4" /> Add student
				</Button>
				<span
					className={
						Math.round(sum * 100) === Math.round(total * 100)
							? "text-muted-foreground text-xs"
							: "text-destructive text-xs"
					}
				>
					{sum.toLocaleString()} of {total.toLocaleString()}
				</span>
			</div>
			<div className="flex gap-2">
				<Button type="button" variant="outline" onClick={() => setOpen(false)}>
					Cancel
				</Button>
				<Button
					type="button"
					disabled={!valid}
					onClick={() =>
						onSplit(
							parts.map((part, index) => ({
								name: part.name,
								amount: amounts[index] ?? 0,
							})),
							type as NonNullable<ImportRow["type"]>,
						)
					}
				>
					Split into {parts.length} rows
				</Button>
			</div>
		</section>
	);
}
