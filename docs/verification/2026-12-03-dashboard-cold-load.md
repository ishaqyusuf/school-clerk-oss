# School Clerk cold-load measurements

3 December 2026. Baseline `947eb647` includes the approved Next.js 16.5 upgrade and public-app lint changes. The candidate changes dashboard client imports.

| App and route | Before JS (KiB) | After JS (KiB) | JS responses before → after | Median LCP before → after (ms) |
| --- | ---: | ---: | ---: | ---: |
| Marketing `/` | 176.1 | 176.1 | 8 → 8 | 292 → 304 |
| Dashboard tenant `/login` | 935.4 | 398.7 | 28 → 23 | 276 → 284 |
| Dashboard root `/sign-up` | 958.2 | 444.9 | 30 → 27 | 296 → 312 |
| School site `/enroll/[code]` | 224.4 | 224.4 | 10 → 10 | 136 → 132 |

### Measurement conditions

All three web apps passed a Next.js 16.5.0 Turbopack production build with the local database profile and Node 22. The candidate rebuilt the dashboard. Marketing and school-site used the same production artifacts for both control runs. Marketing home and dashboard sign-up were prerendered. Tenant login and enrollment were request-rendered. Local servers used ports 4711–4713.

Playwright ran desktop Chrome 158.0.8127.109 in a private temporary profile for each series and a fresh, cache-disabled browser context for every navigation. Viewport 1440 × 900, device scale factor 1, service workers blocked, US English. CDP throttling used 2× CPU slowdown, 40 ms network latency, 1,500,000 bytes/s down and 500,000 bytes/s up. Each sample required the expected final URL, HTTP 200 and page content. A buffered Largest Contentful Paint observer captured the last candidate through two seconds after load, before input. The three main routes rotated in the same order. The school-site control used a separate synthetic enrollment fixture and five loads per series.

Initial JS sums one copy of each distinct successful .js response URL seen during that window, including speculative downloads. Each corresponding production asset was gzip-compressed separately at level 9. One KiB is 1,024 bytes. HTML, inline Flight data, CSS, fonts, request headers and source maps are outside the metric. A real CDN can negotiate another encoding. Local server processes and the database were warm, and the machine was shared. The five-load samples show a large byte reduction and no observed LCP improvement on the dashboard.

| Route | Before LCP samples (ms) | After LCP samples (ms) |
| --- | --- | --- |
| Marketing `/` | 1520, 288, 280, 292, 292 | 596, 304, 296, 296, 304 |
| Dashboard tenant `/login` | 456, 272, 276, 276, 276 | 484, 284, 300, 284, 284 |
| Dashboard root `/sign-up` | 652, 292, 292, 296, 300 | 676, 312, 300, 312, 300 |
| School site `/enroll/[code]` | 220, 136, 136, 128, 132 | 136, 128, 132, 132, 124 |

### Largest dashboard routes and dependencies

The build inventory combines the route’s root runtime files with its layout and page JavaScript entries, deduplicates chunk paths, and applies the same gzip calculation. These figures describe the production manifest. Authenticated browser LCP was outside this sample.

| Route | Before (KiB) | After (KiB) |
| --- | ---: | ---: |
| `/result` | 1866.1 | 1366.2 |
| `/student-report` | 1444.2 | 944.3 |
| `/academic/reports` | 1432.3 | 932.4 |
| `/teacher/reports` | 1432.3 | 932.4 |

The largest baseline chunk fetched by both public dashboard routes was 360.1 KiB and contained React Email, Tailwind and css-tree. The root notification provider imported the email-template registry despite having no dashboard consumers. The bell and feed use scoped tRPC queries, and immediate toasts have their own viewport. Two baseline Sentry-bearing chunks were 107.2 and 67.7 KiB, including replay code. Named SDK imports retain the configured production initialization, trace sampling, logs and router transitions. After the change the largest login chunks contained React DOM (93.5 KiB) and Sentry (46.8 KiB). Sizes apply to entire chunks, which can contain multiple packages. The result viewer also ships a 340.7 KiB PDFKit-bearing chunk to render the PDF itself.

### Interaction and build checks

A synthetic local school used its own HTTPS loopback test endpoint on port 4714. Submitting with Enter from the password field fetched the deferred code on demand. Hover and keyboard Tab onto Sign in each fetched two chunks before submission and made zero sign-in requests. Each flow sent one sign-in request, returned HTTP 200, reached the school home page and read back the expected signed-in user. No page errors occurred. The production login omitted the development-only account picker.

All 21 workspace typechecks passed, as did both public app linters, 54 navigation and tenant-URL tests, and the admission document smoke fixture. The release scope has two Vercel apps and a Trigger.dev worker. The school-site runtime was verified locally.
