import { ImportCenter } from "@/features/import-center/import-center";
import {
	DashboardAccessError,
	requireDashboardModules,
} from "@/lib/module-access";
import { Suspense } from "react";

export const metadata = { title: "Import center" };

export default async function Page() {
	try {
		await requireDashboardModules(
			["BILLING_FINANCE", "STUDENT_MANAGEMENT"],
			["Admin", "Accountant"],
		);
	} catch (error) {
		if (!(error instanceof DashboardAccessError)) throw error;
		return (
			<p role="alert" className="p-4 text-sm">
				{error.message}
			</p>
		);
	}
	return (
		<Suspense
			fallback={
				<p className="text-muted-foreground text-sm">Loading import center…</p>
			}
		>
			<ImportCenter />
		</Suspense>
	);
}
