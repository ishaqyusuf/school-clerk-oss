"use client";

import { useAuth } from "@/hooks/use-auth";
import { IMPORT_CENTER_PATH } from "@/features/import-center/model";
import { Button } from "@school-clerk/ui/button";
import { Upload } from "lucide-react";
import Link from "next/link";

export function PaymentImportAction() {
	const auth = useAuth();
	if (
		auth.role !== "ADMIN" &&
		auth.role !== "Admin" &&
		auth.role !== "Accountant"
	) {
		return null;
	}

	return (
		<Button asChild variant="outline" className="w-fit gap-2">
			<Link href={IMPORT_CENTER_PATH}>
				<Upload className="size-4" />
				Import
			</Link>
		</Button>
	);
}
