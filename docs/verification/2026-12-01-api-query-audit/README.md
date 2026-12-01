# API database query audit • 1 December 2026

School Clerk batches classroom subject assignments and indexes score lookups by assessment. The observable change is the amount of database work per request. The classroom mutation retains its transaction, term selection and existing module guard.

## Route coverage

The [route inventory](routes.tsv) reconciles against all 331 procedures in the running tRPC registry (175 reads and 156 mutations). It also covers 47 exported HTTP methods in 27 Next.js API route files across dashboard, marketing and school-site, plus Hono's static root. Five additional rows describe shared middleware and hooks. Next's tRPC catch-all delegates to the same registry. [Better Auth](auth.tsv) expands the auth catch-all into 31 registered endpoint definitions, including conditional provider and development paths.

Read a route's site IDs against the [database call sites](query-sites.tsv). The source location identifies the exact helper, query, predicates and projection. Relation field names refer to inline Prisma input, including relation filters and nested writes. Named select objects and dynamic selectors are visible at the linked source location. Schema relations live in `packages/db/src/schema/`. The inventory follows TypeScript declarations, import aliases, workspace barrels, callbacks and tagged SQL. It lists possible paths through the source, including conditional branches. The number of sites is not a count of SQL statements. Prisma may fetch a relation separately, and one site may run repeatedly. Dynamic AI tool selection, framework dispatch and background job execution depend on runtime input. Only the benchmarked paths have measured SQL counts.

- tRPC context conditionally reads SchoolProfile by ID. Authenticated routes read Session by ID or token, with live User and tenant checks. Module procedures also verify the school/account and load SchoolModuleConfiguration. Platform admin procedures apply their role check after authentication. Read-after-write middleware currently forwards the client.
- Successful authenticated mutations can also enter the activity notification dispatcher. A warm empty school rule cache avoids fan-out. With enabled rules, up to 50 candidate activities can trigger claim, recipient, preference and delivery reads/writes. Revalidation at the point of delivery protects revocation and concurrent claims.
- The dashboard proxy matcher excludes the API prefix. HTTP routes that need a workspace resolve their own identity. The regional routing handler resolves tenant workspace against the signed request. The PDF result and report-card handlers call the assessment sheet per distinct department (at most 200 submitted term forms). The report-card handler also calls the print-context procedure. The admissions PDF loads application/school/template data. Retired chat methods, the receipt placeholder and the analytics collector forwarder have no handler-local PostgreSQL query.
- Better Auth uses its Prisma adapter over User, Session, Account and Verification. Its origin, live-session, password identity and recovery hooks are listed under `initAuth`. Session middleware may invoke the session path and refresh or remove a session. Provider callbacks delegate identity reconciliation to the provider helper. The auth table names direct adapter operations where the installed version exposes them.
- Exact list totals can involve a second count query via `queryResponse`. The default list size in that helper is 20. Check each input schema before assuming a hard maximum. The shared Prisma extension adds a live-row filter to top-level findFirst/findMany on soft-deletable models when one was omitted.

## Classroom subject assignments

The old mutation read each stream × subject pair, then inserted or updated it separately. The new code reads all matching live offerings once, keeps the oldest live ID per pair, archives duplicates and deselections, and inserts missing offerings in batches of up to 1,000. It revives the matching school-level subject title while keeping archived stream-level offerings archived. Stream metadata updates still scale with the number of streams. The existing enclosing classroom write serializes edits of the same classroom.

| Streams × subjects | SQL statements before → after | Before median, ms (two blocks) | After median, ms (two blocks) |
| --- | --- | --- | --- |
| 1 × 1 | 22 → 22 | 25.9, 85.7 | 14.3, 22.1 |
| 4 × 1 | 31 → 22 | 25.5, 24.7 | 17.4, 23.5 |
| 4 × 8 | 94 → 23 | 62.6, 83.7 | 22.9, 41.7 |

Each block discarded three warm-up requests and timed nine. Old/new/new/old blocks used the same Hono application and authenticated tRPC endpoint, switching only the registered procedure implementation. Each call began with the same synthetic assignments. Counts include middleware, nested Prisma reads and transaction commands. Timing includes local dispatch through response serialization and excludes client network and Vercel startup.

For four streams and eight subjects, representative PostgreSQL execution plans cover 77 subject/assignment statements before and six after. The initial comparison summed to 1.975 ms and 0.461 ms of database execution respectively. Most of the endpoint improvement comes from reducing round trips. PostgreSQL retained sequential scans on the small offering set. Another index would still leave each application round trip in the original loop. Per-statement SQL, operators, row counts and buffer hits are in the [plan ledger](classroom-and-print-plans.tsv).

All three workloads produced equal before/after hashes of ordered persisted offering identities, scopes and archive flags. Generated IDs on new rows and wall-clock audit timestamps were normalized. Fixtures included missing, archived, duplicate, deselected and other-term offerings. Two concurrent saves completed with one live offering per selected pair. Missing-session and disabled-module requests were denied on the disposable database.

## Assessment score reads

Prisma loads nested assessmentResults by classSubjectAssessmentId. The existing uniqueness index starts with studentId and studentTermFormId. The new B-tree on the assessment ID supports this different lookup. One index entry is maintained per score row. Insertions, deletions and changes to the assessment reference incur index work. The unique constraint is retained.

A PostgreSQL 16 Docker fixture contained 3,120 score rows (120 assessment columns × 26 roster students). The single-column lookup returned 26 rows and the four-column lookup 104. The initial single-column query went from a sequential scan in 0.147 ms to a bitmap index/heap scan in 0.088 ms. Four columns took 0.191 ms before and 0.118 ms after. Both inputs returned byte-identical API responses and 17 SQL statements in both runs.

In a same-process index-on/off/off/on comparison, the two single-column endpoint medians without the index were 128.5 and 177.4 ms, versus 87.0 and 154.6 ms with it. Four-column medians were 83.4 and 83.4 ms without it, versus 91.1 and 90.6 ms with it. Each median covers 15 warm local requests. Database work improved, while endpoint latency varied with the host. No general end-to-end speedup is established for this read. The [unabridged score plans](recording-plans.json) include the parameterized statement, synthetic parameters, buffer statistics and timings.

## Candidates retained for follow-up

| Path | Finding and disposition |
| --- | --- |
| assessments.getPrintLogs | A candidate school/term/time index reduced a 24,000-row synthetic sort/filter query from a sequential scan of 24,000 rows to a bitmap scan of 200 followed by a sort. The observed live table occupied 24 KiB. A sequential scan is inexpensive at that size. The candidate was removed from the schema before release. |
| staff.getStaffList and assessments.getRecordingContextOptions | Effective academic access is resolved inside a per-staff or per-term loop. A bulk resolver must preserve all four grant modes, legacy assignments, role scope and session boundaries. The staff list also loads labels per qualifying teacher. These N+1 paths remain open. |
| Report PDF endpoints | One sheet read per distinct department. A shared multi-department read needs equivalent teacher scope and output ordering. |
| Finance reconciliation and notifications | Repeated work exists per term form and per recipient. Finance holds a per-form lock and records charge changes. Notifications recheck live delivery permissions and preferences. Batching only invariant reads is a separate change. |
| Legacy first-term report printing | Student print data repeats subject, definition and score reads per classroom. The historical Posts dataset lacks a recorded school owner. The audit leaves it untouched pending the ownership or retirement decision in ADR-0043/0050. |
| subjects.getSubjects | Its compatibility rename runs on reads. Moving this write requires a data-owner decision on the rename and its scope. |
| Search and activity filters | Case-insensitive substring and JSON-path predicates can scan tenant subsets. The activity feed already has school/date, school/user/date and school/type/date indexes. Broad aggregates and tiny lookup tables can legitimately scan. Table-level counters alone do not establish that a particular route needs a new index. |

No production mutation, email, payment, purge or job was triggered to benchmark an endpoint. For classroom plans PostgreSQL replayed the captured write SQL only on disposable synthetic data inside a rolled-back transaction. Production plan verification uses a read-only transaction with a statement timeout. Client-side network latency, production authenticated endpoint percentiles, CPU per 1,000 invocations and a route-specific production request denominator were unavailable.

[Follow-up measurements and permission checks for the staff directory, teacher term selection and multi-department PDFs](../2026-12-01-staff-and-report-queries/README.md).
