# Request: weigh a longer default idle time for the pool of connections to PostgreSQL

- **Filed by:** WebArchi
- **Issue:** to follow
- **Kind:** improvement
- **Urgency:** not urgent: WebArchi sets the variable in its own stacks meanwhile

## Need

WebArchi reads a view, a model tree, or a model's details from HealthyData in a few to a dozen calls. Its users pause between such reads: they look at a view, think, and then edit or open the next one. The first read after a pause of 10 s or more cost about 35 ms more in HealthyData than the same read right after another one, on reads that take about 30 ms.

## Current behavior

`DatabaseService` (`src/infrastructure/db/database.service.ts`) creates its pools with `idleTimeoutMillis: this.config.DB_IDLE_TIMEOUT_MS`. The variable defaults to 10,000 ms, with at least 1,000 (`src/validation/env.schema.ts`). A connection that has been idle for 10 s is closed. The next call that needs one opens a new connection: TCP, TLS with the client certificate of `DB_SSL_MODE=verify-full`, and PostgreSQL's authentication. Calls that run at once need as many connections. Under a client that reads one call after another, only one connection stays open, and a client that then makes two calls at once pays for a second.

Measured by WebArchi on its test stack, HealthyData `main` at `f6071c6`, on a read of a view of 10 calls through WebArchi's app-api. The time is the time in HealthyData, the union of the calls' intervals:

| | With the default of 10 s | With `DB_IDLE_TIMEOUT_MS=600000` |
| --- | --- | --- |
| A read right after another | 27 to 38 ms | 26 to 38 ms |
| The first read after 10, 20, or 31 s of quiet | 66 to 71 ms | 33 to 38 ms |
| Four reads at once after 31 s of quiet, until the last answer | 126 to 142 ms | 83 to 100 ms |

Reading two resources at once instead of one after the other made that read about 17 ms slower. The calls came 31 s apart, so the second connection had been closed each time. With the longer idle time, the read at once cost as much as the reads one after the other.

The connections of WebArchi's app-api to HealthyData stayed open throughout, as HealthyData's `Keep-Alive: timeout=72` asks. The cost was that of the pool's connections to PostgreSQL alone.

## Expected behavior

WebArchi does not ask for a particular change. It asks HealthyData to assess critically whether its default should be longer, and to set out the advantages and disadvantages before it decides. For HealthyData's other consumers too, the first call after a pause would not open a connection. The points WebArchi found, for that assessment:

- **For a longer default:**
  - no new TLS connection to PostgreSQL after a pause;
  - calls at once that do not pay for a connection each;
  - a gain that every client gets without setting anything.
- **Against, or to weigh:**
  - **Idle sessions in PostgreSQL.** They stay open longer, at most `DB_POOL_MAX` and the health pool's one per pool generation, and twice that while the TLS files are renewed and the retiring pools finish their work. A deployment with many HealthyData instances against one PostgreSQL may feel that in `max_connections`.
  - **The server certificate of a kept connection.** A connection goes on with PostgreSQL's server certificate of its handshake after that certificate is renewed. `/health` reports PostgreSQL's certificate from the last connection opened (`recordServerCertificate`), so under steady use that report can name a certificate that was renewed since.
  - **A restart of PostgreSQL** ends the kept connections. HealthyData logs each as `Unexpected PostgreSQL pool error`, where after 10 s of quiet the pool often held none.
  - **Networks that end idle TCP connections** (NAT, firewalls, load balancers) in other deployments. `keepAlive: true` on the sockets may cover that, depending on their timeouts.
  - **The minimum of 1,000 ms** in the schema rules out `0`, which node-postgres reads as "never close". Whether that should stay so belongs to the same assessment.
- **Alternatives that WebArchi sees:**
  - a longer default, for example a few minutes;
  - the present default, with the trade-off documented for clients, so that each sets the variable for its own pattern of use;
  - a fixed number of connections kept open, which node-postgres's pool does not offer by itself.

WebArchi has set `DB_IDLE_TIMEOUT_MS: 600000` in its own stacks (WebArchi #249), so nothing waits for this request.
