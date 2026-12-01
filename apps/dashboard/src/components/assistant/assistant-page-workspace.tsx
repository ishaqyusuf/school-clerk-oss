"use client";
import { Suspense, useCallback } from "react";
import { PageTitle } from "@school-clerk/ui/custom/page-title";
import { useQuickAssistantStore } from "@/store/quick-assistant";
import { AssistantSummaries } from "./assistant-summaries";
export function AssistantPageWorkspace() {
	const register = useCallback((target: HTMLDivElement | null) => {
		useQuickAssistantStore.setState({
			target,
			...(target ? { initialized: true, opened: false } : {}),
		});
	}, []);
	return (
		<>
			<PageTitle>Assistant</PageTitle>
			<Suspense>
				<AssistantSummaries />
			</Suspense>
			<div ref={register} className="h-[calc(100dvh-8rem)] min-h-96" />
		</>
	);
}
