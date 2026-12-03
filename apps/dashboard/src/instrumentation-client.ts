import { captureRouterTransitionStart, init } from "@sentry/nextjs";

if (process.env.NODE_ENV === "production") {
  init({
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    environment: process.env.NODE_ENV,
    tracesSampleRate: 0.1,
    enableLogs: true,
    debug: false,
  });
}

export const onRouterTransitionStart =
  process.env.NODE_ENV === "production" ? captureRouterTransitionStart : () => {};
