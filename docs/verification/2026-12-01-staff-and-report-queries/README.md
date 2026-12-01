# Staff access, term selection and PDF query verification

The comparison uses release `ab15110f` and the candidate in this commit on the same disposable PostgreSQL database. Staff counts include module and session checks. PDF timings cover the dashboard GET through consumption of the rendered response, including the report-card print context.

| Path | Staff, terms or departments | SQL statements before → after | Median elapsed ms before → after |
| --- | ---: | ---: | ---: |
| Staff directory | 1 | 31 → 25 | 15.4 → 14.3 |
| Staff directory | 10 | 130 → 25 | 21.4 → 14.0 |
| Teacher, requested term | 1 | 21 → 21 | 11.2 → 12.4 |
| Teacher, requested term | 6 | 54 → 21 | 14.8 → 11.6 |
| Teacher, date fallback | 1 | 21 → 21 | 12.3 → 12.5 |
| Teacher, date fallback | 6 | 54 → 22 | 13.0 → 14.8 |
| Result PDF | 1 | 48 → 31 | 75.8 → 59.9 |
| Result PDF | 4 | 156 → 31 | 119.4 → 94.9 |
| Report-card PDF | 1 | 56 → 40 | 109.5 → 96.0 |
| Report-card PDF | 4 | 164 → 40 | 177.0 → 160.4 |

The directory resolves all eligible staff together and loads classroom and subject labels once. Teacher term selection resolves the requested or cookie term directly. With multiple terms and a date fallback it checks assignments together, then loads the chosen term through the existing single-teacher resolver to retain the classroom order and default. Both PDF handlers authorize and fetch the requested departments in one group and retain full class rosters for ranking. The report-card template and signature context remains a separate request.

The six-term date fallback used 32 fewer statements and measured 1.8 ms slower at the median. The requested and cookie-selected paths avoid the fallback query. PDF rendering still grows with page count.

## Measurement boundaries

The schema-only fixture contained 20 schools with six terms each. The measured school had 10 teacher accounts, 15 staff-term profiles, four streams, 192 course offerings, 48 students and 384 marks. The teacher printing PDFs could see one of eight subjects per stream. Staff directory search matched one or ten staff. Teacher selection used accounts with one and six profiles. The most recent dated term had no grants, so the six-term default chose the preceding assigned term.

The harness used Bun and a six-connection pool. It dispatched actual tRPC requests through Hono and called both Next.js PDF GET handlers. The browser session and workspace cookie were supplied from the fixture. The dashboard validated the session actor, school and modules against PostgreSQL. Its HTTP batch transport was looped back into Hono. PDF fonts, template rendering and response bytes were included. Each process discarded two warm-ups and measured 14 API or eight PDF requests per case. These local warm measurements exclude production network latency and Vercel startup. [Individual timings and ordered output hashes](timings.json).

## PostgreSQL plans

After each measured case, the harness replayed the first occurrence of every distinct SELECT shape with its captured bindings using `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)`. The archive contains actual rows, loops, timing, buffers, SQL, synthetic parameters and statement frequency for each shape in each case. The individual replay times exclude network transport, pool wait and PDF layout. [Full PostgreSQL plans](postgres-plans.json.gz).

| Example | Version | Calls of this shape | Root node | Rows per replay | Shared blocks | Execution ms |
| --- | --- | ---: | --- | ---: | ---: | ---: |
| Staff directory | before | 10 | Seq Scan | 1 | 1 | 0.013 |
| Staff directory | after | 1 | Aggregate | 271 | 19 | 0.539 |
| Result PDF | before | 4 | Hash Join | 12 | 7 | 0.062 |
| Result PDF | after | 1 | Hash Join | 48 | 16 | 0.078 |

The first directory sample is one teacher’s grant read. The replacement query returns the complete directory’s authorized department and offering memberships. The PDF samples are assessment-result reads for one versus four departments. Sequential scans of the small grant relations and set reads of the selected school’s departments are inexpensive here. The measured saving comes from eliminating repeated reads and dispatch. This change adds no index or schema migration.

## Access and ordering checks

- Compared the full serialized directory and recording-context responses before and after at both cardinalities, including stats, labels, term order, chosen classroom and subject order.
- Checked requested term, cookie term, an unassigned preferred term, invalid preferences and the dated fallback. A valid explicit or cookie term with no grants still returns an empty classroom list.
- Compared page text, page boundaries, marks and ranks for both PDF formats. A request across four departments printed pupils 04, 01, 03 and 02 in that order. The teacher saw only the assigned subject and each student ranked within a roster of 12. Verified the internal sheet loader returns departments in its input order and students in gender/name order.
- Both PDF handlers returned 200 for permitted teacher and administrator requests, 403 for a mixed allowed/denied selection, 401 signed out, 403 for the other fixture school and 404 for missing forms. The bulk loader is private to the server. The existing 200-form limit and module and role guards still apply.
- A rollback-only database regression compares batch results with individual access across all four grant scopes, legacy ALL and SELECTED assignments, explicit legacy subjects, repeated grants, deleted records, mismatched sessions, another school and empty departments. Duplicate live staff-term profiles use the lowest profile ID consistently. A read-only production aggregate found zero duplicate groups before release.

Run the regression with `STAFF_ACCESS_DB_TEST=1 bun test packages/db/src/staff-academic-access-batch.integration.test.ts` and a local PostgreSQL `DATABASE_URL` with the project schema.
