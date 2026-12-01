import { z } from "zod";

import { createHrefNotificationAction } from "../actions";
import { channelHelpers } from "../channels";
import { defineSchoolNotification } from "./shared";

/**
 * A scheduled Assistant summary (ADR-0111). The summary job composes the
 * headline and body; email is rendered and sent by the job itself.
 */
const schema = z.object({
	body: z.string().min(1),
	link: z.string().min(1),
	title: z.string().min(1),
});

export const assistantSummary = defineSchoolNotification({
	buildAction: (payload) =>
		createHrefNotificationAction({ href: payload.link, label: "Open summary" }),
	buildBody: (payload) => payload.body,
	buildEmailTemplate: () => null,
	buildLink: (payload) => payload.link,
	channels: channelHelpers.inApp(),
	schema,
	title: (payload) => payload.title,
	variant: "info",
});
