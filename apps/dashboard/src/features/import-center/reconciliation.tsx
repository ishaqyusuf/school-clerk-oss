"use client";

import { Button } from "@school-clerk/ui/button";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@school-clerk/ui/table";
import { useState } from "react";
import { type ImportDraft, reconcile, termLabel } from "./model";
import type { ImportReview } from "./use-import-review";

const ngn = new Intl.NumberFormat("en-NG", {
	style: "currency",
	currency: "NGN",
	maximumFractionDigits: 0,
});

export function Reconciliation({
	draft,
	review,
}: {
	draft: ImportDraft;
	review: ImportReview;
}) {
	const [open, setOpen] = useState(false);
	const terms = review.context?.terms ?? [];
	const rows = reconcile(
		draft,
		(row) => review.plan.scopes.get(row.id)?.collection ?? null,
		(row) => review.rowState(row).status,
	);
	const label = (id: string) => {
		const term = terms.find((candidate) => candidate.id === id);
		return term ? termLabel(term) : "Term not set";
	};
	const imported = rows.reduce((sum, row) => sum + row.imported, 0);
	const file = rows.reduce((sum, row) => sum + row.file, 0);
	return (
		<section
			aria-label="Reconciliation"
			className="rounded-lg border px-3 py-2 text-sm"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p>
					<span className="font-medium">Totals</span> · {ngn.format(imported)}{" "}
					imported of {ngn.format(file)} in this file
				</p>
				<Button
					size="sm"
					variant="ghost"
					onClick={() => setOpen((value) => !value)}
				>
					{open ? "Hide by term" : "Show by term"}
				</Button>
			</div>
			{open && (
				<div className="mt-2 overflow-x-auto">
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Collection term</TableHead>
								<TableHead>Kind</TableHead>
								<TableHead className="text-right">In file</TableHead>
								<TableHead className="text-right">Imported</TableHead>
								<TableHead className="text-right">Ready</TableHead>
								<TableHead className="text-right">Needs review</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{rows.map((row) => (
								<TableRow key={`${row.term}:${row.kind}`}>
									<TableCell>
										<bdi>{label(row.term)}</bdi>
									</TableCell>
									<TableCell>{row.kind}</TableCell>
									<TableCell className="text-right tabular-nums">
										{ngn.format(row.file)}
									</TableCell>
									<TableCell className="text-right tabular-nums">
										{ngn.format(row.imported)}
									</TableCell>
									<TableCell className="text-right tabular-nums">
										{ngn.format(row.ready)}
									</TableCell>
									<TableCell className="text-right tabular-nums">
										{ngn.format(row.open)}
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</div>
			)}
		</section>
	);
}
