# PKI: certificate authority, certificates and trust

The certificate authority, the certificates and the database roles of [ADR 0001](../architecture/adr-0001-authentication-and-authorization.md) (decisions 5 to 8); the [authentication plan](../architecture/authentication-implementation-plan.md) records why they are as they are. This document is the reference for every environment that runs HD: HD's own development stack (`docker-compose.yml`), the Docker stacks of the consuming applications, and hosts in production. Consumers copy the pattern and the scripts in `scripts/pki/` rather than inventing their own (coordination rule 8).

## The pattern in short

- **One CA per environment**, run as [step-ca](https://smallstep.com/docs/step-ca/). A development stack, a test stack, a preview and production never share a CA.
- **Leaf certificates live 24 hours** (step-ca's default) and are renewed at two thirds of their lifetime. The short lifetime is the revocation mechanism; there is no CRL or OCSP.
- **Server certificates** carry the DNS names their callers use as SANs. **Client certificates** carry the identity as CN: for a caller of HD the `certificateSubject` of its client in `AUTH_CLIENTS`, by convention the client id; for a caller of PostgreSQL the database role. HD holds both kinds: a server certificate for its listener and a client certificate for PostgreSQL. PostgreSQL holds a server certificate; the migration step and HD's callers hold client certificates.
- **Trust is a file**, `root_ca.crt`, obtained over the network from the CA and checked against the root's **fingerprint**, which reaches every host out of band (pinned in configuration, or handed on by the CA's host group in a disposable stack). Never a bare URL, never a copied root.
- **A companion per certificate** owns the files: a sidecar container in a Compose stack, the `step` CLI with systemd timers on a host.
- **NTP on every host.** A 24-hour certificate renewed after 16 hours does not survive a clock that is hours off.

## Files

| File | Role |
| --- | --- |
| `scripts/pki/ca-entrypoint.sh` | CA entrypoint (`bash`, on the `smallstep/step-ca` image): the image's initialisation, then the certificate policy from `CA_POLICY_ALLOW_CN` and `CA_POLICY_ALLOW_DNS` in `config/ca.json`, then step-ca |
| `scripts/pki/issue-and-renew.sh` | Sidecar entrypoint: bootstrap trust, issue the certificate, renew it, reload the process, health check |
| `scripts/pki/wait-for-files.sh` | Entrypoint wrapper for a process whose sidecar joins its PID namespace (PostgreSQL): waits for the certificate files, then starts the process |
| `scripts/pki/pg-hba.sh` | The `pg_hba.conf` template: TCP only over TLS, only from the given address ranges |
| `docker/postgres/initdb/30-pg-hba.sh` | Writes `pg_hba.conf` from the template when the PostgreSQL volume is initialised |
| `docker-compose.yml` | HD's development stack, the worked example of everything below |

The scripts are POSIX `sh` and run on the `smallstep/step-cli` and `postgres:*-alpine` images, except `ca-entrypoint.sh`, which runs with the `bash` and `jq` of the `smallstep/step-ca` image. `.gitattributes` keeps them on LF line endings, also in a checkout on Windows.

## Compose stacks: as if on separate hosts

A Compose stack is laid out like the hosts in production, so that it tests the production configuration (see "Stacks as if on separate hosts" in the plan). HD's stack runs HD's reference image, as a deployment does ([ADR 0010](../architecture/adr-0010-reference-production-image.md)):

- **Host groups.** A process and its certificate sidecar(s) form a host group. Its `*_certs` volume is mounted by nobody else. In HD's stack: `ca` (with the one-shot `ca-fingerprint`); `postgres` + `postgres-cert`; `api` + `api-cert` (its HTTPS certificate) + `api-db-cert` (its client certificate for PostgreSQL), with `tools`, HD's development tools, which seed the example data and run the database half of the TLS smoke test with HD's settings and database certificate; `schema` + `schema-cert`, the migration step; `client-cert`, the client certificate of the development client `hd-dev`, standing for a caller's host group whose process is the operator on the machine.
- **One network per hop.** `net-ca` (sidecars ↔ CA, `internal: true`), `net-db` (HD ↔ PostgreSQL, `internal: true`, fixed subnet), `net-api` (HD ↔ its callers). A process that has no business with PostgreSQL is not on `net-db` and cannot resolve or reach it.
- **Names as in production.** Each host group has a domain-like network alias (`ca.hd-dev.test`, `postgres.hd-dev.test`, `healthydata.hd-dev.test`) next to its service name; certificates carry the aliases as SANs and callers use them.
- **Published ports** only for what an operator on the machine needs: HD on `127.0.0.1`. PostgreSQL and the CA publish nothing; database administration is `docker compose exec postgres psql -U onedb -d onedb`, the equivalent of a shell on the database host.
- **What a stack cannot mimic:** NTP is the machine's; the sidecar's SIGHUP through a shared PID namespace stands for `systemctl reload postgresql`; `internal: true` stands for a firewall.

Each stack needs its own subnet for `net-db`. HD's development stack uses `10.231.1.0/24` (`HD_NET_DB_SUBNET` changes it, as CI's TLS smoke test does); a stack on the same machine picks another range that no other Docker network uses (`docker network inspect` shows them).

### The CA

```yaml
ca:
  image: smallstep/step-ca:0.30.2
  entrypoint: ["/bin/bash", "/pki/ca-entrypoint.sh"]
  environment:
    DOCKER_STEPCA_INIT_NAME: <Application> <environment> CA
    DOCKER_STEPCA_INIT_DNS_NAMES: ca.<stack>.test,ca,localhost
    DOCKER_STEPCA_INIT_PROVISIONER_NAME: <application>
    DOCKER_STEPCA_INIT_PASSWORD_FILE: /run/secrets/ca_provisioner_password
    CA_POLICY_ALLOW_CN: <every CN of the stack>         # "Certificate policy" below
    CA_POLICY_ALLOW_DNS: <every DNS SAN of the stack>
  secrets: [ca_provisioner_password]
  volumes: [step_ca_data:/home/step, ./scripts/pki:/pki:ro]
  networks:
    net-ca:
      aliases: [ca.<stack>.test]
  healthcheck:
    test: ["CMD", "step", "ca", "health", "--ca-url", "https://localhost:9000", "--root", "/home/step/certs/root_ca.crt"]
```

On an empty volume the image runs `step ca init`: a root and an intermediate certificate, and one JWK provisioner whose password is the provisioner password. The image uses the same password for the intermediate key and stores it in the volume, so the CA restarts unattended.

The provisioner password is the one secret of the CA. It comes from a Compose secret, never from the compose file:

```yaml
secrets:
  ca_provisioner_password:
    environment: CA_PROVISIONER_PASSWORD   # from the shell or the project .env
```

Compose refuses to start when the variable is unset. Only the CA and the sidecars list the secret. The step-ca image prints the password once in its log during the initialisation (`Your CA administrative password is: …`); do not paste the first log of a CA anywhere. A disposable stack may use a fixed, documented password; a persistent one generates it once (`openssl rand -hex 32`) and keeps it with the stack's other secrets.

**Persistent or ephemeral.** A development stack, a preview and production keep the CA in a named volume, which is backed up with the database volume. A disposable test stack may give the CA an anonymous volume, so every start has a new CA and new certificates.

### The fingerprint

Every sidecar checks the root it fetches against the fingerprint, the SHA-256 of the root certificate in DER form. Two sources, combinable:

- **Pinned:** `CA_FINGERPRINT` in the environment (from `.env`). Use it for a persistent CA. After the first start:

  ```bash
  docker compose exec ca step certificate fingerprint certs/root_ca.crt
  ```

  and put the value in `.env` as `CA_FINGERPRINT=…`.
- **Handed on:** the one-shot `ca-fingerprint` service belongs to the CA's host group (it mounts the CA volume read-only, without a network) and writes only the fingerprint into the small `ca_fingerprint` volume, which the sidecars mount read-only as `CA_FINGERPRINT_FILE`. Use it for an ephemeral CA, and as the fallback in HD's development stack until the fingerprint is pinned. The volume never carries the root certificate or a key.

When both are present and differ, the sidecar stops with an error: the CA was re-initialised (its volume replaced) or a different CA answers. Pin the new value only when you know which of the two happened.

### A sidecar

```yaml
api-cert:
  image: smallstep/step-cli:0.31.0
  user: root
  restart: unless-stopped
  depends_on:
    ca-fingerprint:
      condition: service_completed_successfully
  entrypoint: ["/bin/sh", "/pki/issue-and-renew.sh"]
  environment:
    CA_URL: https://ca.<stack>.test:9000
    CA_FINGERPRINT: ${CA_FINGERPRINT:-}
    CA_FINGERPRINT_FILE: /run/ca-fingerprint/root_ca.fingerprint
    CA_PROVISIONER: <application>
    CERT_SUBJECT: healthydata.<stack>.test
    CERT_SANS: healthydata.<stack>.test,healthydata,localhost
    CERT_OWNER: "1000:1000"   # the user of HD's reference image, which must read the key
  secrets: [ca_provisioner_password]
  volumes:
    - api_certs:/certs
    - ./scripts/pki:/pki:ro
    - ca_fingerprint:/run/ca-fingerprint:ro
  networks: [net-ca]
  healthcheck:
    test: ["CMD", "/bin/sh", "/pki/issue-and-renew.sh", "health"]
```

The process mounts the same volume read-only (`api_certs:/certs:ro`) and depends on the sidecar with `condition: service_healthy`. In HD's `docker-compose.yml` the sidecars take what they share from the extension fields `x-cert-sidecar` and `x-cert-environment`, through YAML anchors, and add their subject, their volume and what else they need.

`issue-and-renew.sh` reads:

| Variable | Meaning |
| --- | --- |
| `CA_URL` | `https://<ca host>:9000` |
| `CA_FINGERPRINT`, `CA_FINGERPRINT_FILE` | The pinned and the handed-on fingerprint; at least one, equal when both are set |
| `CA_PROVISIONER` | The JWK provisioner's name |
| `CA_PROVISIONER_PASSWORD_FILE` | Default `/run/secrets/ca_provisioner_password` |
| `CERT_SUBJECT` | The CN: a DNS name for a server (list it in `CERT_SANS` as well), the client id or database role for a client |
| `CERT_SANS` | Comma-separated DNS names; empty for a client certificate |
| `CERT_DIR`, `CERT_NAME` | Default `/certs` and `tls`: the files are `<CERT_NAME>.crt` (leaf and intermediate), `<CERT_NAME>.key` and `root_ca.crt`. Two sidecars of one host group (a server and a client certificate) use different names in the same volume, as `api-cert` (`tls`) and `api-db-cert` (`db-client`) do in HD's stack; both write the same `root_ca.crt`, and each cleans up only its own staging folder (`.issue.<CERT_NAME>.*`). |
| `CERT_DURATION` | Optional lifetime such as `10m`, for a renewal test; default the provisioner's 24 hours. A renewal keeps the lifetime of the certificate it renews. |
| `CERT_OWNER` | Optional `uid:gid` of the process that reads the files: `70:70` for `postgres:*-alpine`, whose server refuses a key that others can read, and `1000:1000` for HD's reference image, which runs as the user `node` and cannot read a key of root's with mode `0600` |
| `RELOAD_PROCESS` | Optional name of the process to send SIGHUP after each issue and renewal; see PostgreSQL below |

What it does:

1. **Bootstrap** trust with `step ca bootstrap --ca-url … --fingerprint …`, retrying while the CA starts.
2. **Issue** a new certificate with the provisioner password, on every start. A certificate in the volume from an earlier run may have expired (a stack stopped for more than a day), may have other SANs, or may come from a CA that has been re-initialised, and a renewal cannot replace an expired certificate. The files are written next to the target and moved into place, the key with mode `0600`, and `root_ca.crt` is the root the sidecar bootstrapped.
3. **Renew** with `step ca renew --daemon`: at two thirds of the lifetime (with jitter), authenticated by the certificate itself, so the provisioner password is used only at start. A failed renewal is retried every minute. After each renewal the script (`after-renew`) sets the file mode and owner, and reloads the process when `RELOAD_PROCESS` is set.
4. **Watch** the certificate every minute. When it no longer verifies (expired after the CA was unreachable for more than a third of the lifetime), the sidecar exits; the restart policy starts it again, and it issues a new certificate as soon as the CA answers.

The health check passes once the certificate has been issued in this run and while it verifies against `root_ca.crt`.

HD needs no reload command: it watches its certificate files, swaps the TLS context of the running server, and replaces its database pool when its client certificate changes. A consumer's client that reads its certificate per request or on change needs none either.

### PostgreSQL

PostgreSQL reloads its certificate on SIGHUP. The sidecar joins PostgreSQL's PID namespace to send it, which shapes the service:

```yaml
postgres:
  image: postgres:16-alpine
  init: true
  entrypoint: ["/bin/sh", "/pki/wait-for-files.sh", "/certs/tls.crt", "/certs/tls.key", "/certs/root_ca.crt", "--", "docker-entrypoint.sh"]
  command: [postgres, -c, ssl=on, -c, ssl_cert_file=/certs/tls.crt, -c, ssl_key_file=/certs/tls.key,
            -c, ssl_ca_file=/certs/root_ca.crt, -c, ssl_min_protocol_version=TLSv1.2]
  volumes:
    - postgres_certs:/certs:ro
    - ./scripts/pki:/pki:ro
    # …data volume, init scripts
  networks:
    net-db:
      aliases: [postgres.<stack>.test]

postgres-cert:
  # as above, plus:
  pid: "service:postgres"
  environment:
    CERT_OWNER: "70:70"
    RELOAD_PROCESS: postgres
```

- **`pid: "service:postgres"`** makes Compose start PostgreSQL before the sidecar, so PostgreSQL cannot wait for it with `depends_on`. `wait-for-files.sh` waits for the three files instead and then starts the image's entrypoint unchanged.
- **`init: true`** puts Docker's init in front of PostgreSQL as PID 1 of the shared namespace. Without it PostgreSQL is PID 1 and adopts every process the sidecar leaves behind; when the sidecar stops, Docker kills those with SIGKILL, and PostgreSQL takes that for a crashed backend and restarts all connections. The init reaps them instead. (The sidecar also waits for its own children before it exits.)
- **`RELOAD_PROCESS: postgres`** sends SIGHUP to the process named `postgres` whose parent is the init, which is the postmaster and not one of its backends. Before PostgreSQL has started there is no such process, and nothing is sent.
- **`CERT_OWNER: "70:70"`**: the key belongs to the `postgres` user of the image with mode `0600`.
- `ssl_ca_file` is the root that verifies the client certificates of HD and the migration step.

**`pg_hba.conf`.** `scripts/pki/pg-hba.sh` prints a `pg_hba.conf` that accepts TCP connections only over TLS (`hostssl`) from the given ranges and refuses every connection without TLS (`hostnossl … reject`), even when a client asks for one:

| Variable | Meaning |
| --- | --- |
| `API_HOST_CIDR` | Address range HD connects from: the `net-db` subnet in a stack, the HD host on hosts (required) |
| `PG_HBA_DATABASE` | Default `onedb` |
| `PG_HBA_API_USER`, `PG_HBA_API_METHOD` | Role and method of HD's line; default `onedb_api` and `cert`, the client certificate whose CN is the role. `scram-sha-256` takes a password over TLS instead, for a role that has no client certificate yet. |
| `ADMIN_HOST_CIDR`, `PG_HBA_OWNER_USER`, `PG_HBA_OWNER_METHOD` | The line for the migration tooling, written only when `ADMIN_HOST_CIDR` is set: the address range it connects from; default role `onedb_owner`, method `cert` |
| `PG_HBA_LOCAL_METHOD` | The local socket; default `peer` on a host, `trust` in a container, where only `docker compose exec` reaches the socket |

HD's development stack runs it from `docker/postgres/initdb/30-pg-hba.sh` with `PG_HBA_API_USER=onedb_api`, `PG_HBA_API_METHOD=cert`, `ADMIN_HOST_CIDR` (the `net-db` subnet, which the schema step shares with HD; the role in the certificate keeps them apart), `PG_HBA_OWNER_USER=onedb_owner` and `PG_HBA_DATABASE=onedb`. Like every init script this runs only on an empty data volume. An existing volume keeps its `pg_hba.conf`; to apply a newer one without touching data:

```bash
docker compose exec postgres sh -c 'sh /pki/pg-hba.sh > "$PGDATA/pg_hba.conf"'
docker compose exec postgres psql -U onedb -d onedb -c 'SELECT pg_reload_conf()'
docker compose exec postgres psql -U onedb -d onedb -c 'SELECT * FROM pg_hba_file_rules'
```

The last query shows the rules PostgreSQL has loaded and an `error` column for a line it could not parse.

### Database roles

HD connects as `onedb_api`, which reads rows, adds rows and deletes triples, and nothing else ([ADR 0008](../architecture/adr-0008-values-are-erased-by-the-database-owner.md)): no `UPDATE`, no `CREATE`, `ALTER`, `DROP` or `TRUNCATE`, and the datatype catalog `dataTypes` read-only. The schema file is applied as `onedb_owner`, which owns the database and every table in its public schema but cannot create roles or databases. The image's bootstrap superuser (`POSTGRES_USER`, `onedb` in the stacks) runs the init scripts and administration over the local socket only; `pg_hba.conf` has no TCP line for it. Both roles log in with a client certificate whose CN is the role (method `cert`) and have no password; a role for which `pg_hba.conf` asks for `scram-sha-256` instead (`PG_HBA_API_METHOD`, `PG_HBA_OWNER_METHOD`) has one (below, for `onedb_api`).

- `sql/OneDB Owner Role.sql` creates `onedb_owner` and hands it the database and every table of the public schema that another role owns, with the sequences of their identity columns; `sql/OneDB API Role.sql` creates `onedb_api`, takes back what it had, grants it `SELECT` and `INSERT` on every table but `dataTypes` (which it only reads), `DELETE` on `Triples` and the use of every sequence, and sets default privileges, so that tables a later schema version creates as `onedb_owner` are `onedb_api`'s to read and add rows to as well. The schema file takes back the `UPDATE` and `DELETE` that the role file granted before ADR 0008, so a stack's `schema` step narrows an existing volume without this step. It also takes `TEMPORARY` on the database back from `PUBLIC`. The large-object functions that create or write an object, which only a superuser may take back from `PUBLIC`, are taken back by `sql/OneDB API Role.sql`, so an existing volume loses them when the role files are applied again (below; [ADR 0008](../architecture/adr-0008-values-are-erased-by-the-database-owner.md), decision 4). `sql/OneDB API Role.sql` also resets the settings of `onedb_api` (`ALTER ROLE … SET`, for all databases and for each database), which every role may set for itself and which apply to its later connections; one that an operator set goes too. The file names each setting it resets in a `NOTICE`; set one that has to stay, such as a per-role `pgaudit.log`, again after the role files. After the role files, `SELECT setdatabase, setconfig FROM pg_db_role_setting WHERE setrole = 'onedb_api'::regrole;` returns no rows. An HD from before ADR 0008 can no longer create triples on a volume that has had it; [ADR 0008, "Consequences"](../architecture/adr-0008-values-are-erased-by-the-database-owner.md#consequences) gives the statement that grants it `UPDATE` again. Both role files are idempotent and run as the superuser, in that order: on a new volume by `docker/postgres/initdb/20-onedb-roles.sh` after the schema, and by hand (below) whenever the schema file was applied by another role (the test bootstrap applies it as its superuser). `REASSIGN OWNED BY` the bootstrap superuser is not used: it also owns the system catalogs, which cannot change hands.
- A migration host group applies the schema file as `onedb_owner`: in HD's stack the one-shot service `schema` (the `postgres` image's `psql` with `PGSSLMODE=verify-full` and the certificate of `schema-cert`, CN `onedb_owner`, SAN `onedb-owner.<stack>.test`) on every `up`; HD's `api` waits for it to complete. In a deployment, the migration step of the pipeline or a migration host, never HD.
- The CA's policy lists `onedb_api` and `onedb_owner` as CNs and their SANs; HD's database client certificate becomes `CERT_SUBJECT=onedb_api`, `CERT_SANS=onedb-api.<stack>.test`.
- The test suites log in as the bootstrap superuser of a disposable database, because they create it and apply the schema and both role files; HD's own statements then run as `onedb_api`, and the tables are emptied as `onedb_owner`. `tests/onedb-roles.e2e-spec.ts` checks the role files and what each role may do. They no longer run inside the stack.

**The role files on an existing volume.** The superuser applies them over the local socket; they change no data and can run again:

```bash
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U onedb -d onedb \
  -f "/workspace/sql/OneDB Owner Role.sql" -f "/workspace/sql/OneDB API Role.sql"
```

A PostgreSQL container without HD's `sql/` mounted (a consumer's) takes them over stdin instead: `docker exec -i <postgres> psql -v ON_ERROR_STOP=1 -U onedb -d onedb < "OneDB Owner Role.sql"`, then the same for `OneDB API Role.sql`.

A volume from before the roles or from before [ADR 0008](../architecture/adr-0008-values-are-erased-by-the-database-owner.md), decision 4, takes the steps of the [appendix](#appendix-volumes-from-before-the-current-layout).

- **The bootstrap superuser's password on an existing volume.** `POSTGRES_PASSWORD` is read by initdb only; an existing volume keeps the password it was created with. Over TCP the superuser has no `pg_hba` line, so the password opens nothing; to replace it anyway, set it from the secret without putting it on a command line: interactively in `docker compose exec postgres psql -U onedb -d onedb` with `\password onedb`, or without a prompt from the container's environment with psql's `\getenv pw POSTGRES_PASSWORD` followed by `ALTER ROLE onedb PASSWORD :'pw';` (after the `.env` value reached the container).
- **The password of `onedb_api`.** With the method `cert` the role has no password. Where `pg_hba.conf` asks for `scram-sha-256` (`PG_HBA_API_METHOD`), the superuser sets one, before or after the role files, with psql's `\password onedb_api`, which sends the server only the verifier. `ALTER ROLE onedb_api PASSWORD '…'` gives the same verifier, but sends the password itself, which the server log keeps under `log_statement = ddl` or `all`. Under PostgreSQL's default `password_encryption = scram-sha-256` both give a verifier of the standard SCRAM-SHA-256 form, which `sql/OneDB API Role.sql` keeps. Keep `scram_iterations` at 100,000 or below for this password, PostgreSQL's default being 4,096: HD's PostgreSQL client refuses a verifier with more iterations, and HD could no longer log in. The role file removes a verifier of any other form, such as an MD5 verifier, which `scram-sha-256` does not accept, or a SCRAM-SHA-256 verifier with a salt of another length than 16 bytes or an iteration count above 2,147,483,647, and says so in a `NOTICE`; then set the password again ([ADR 0008](../architecture/adr-0008-values-are-erased-by-the-database-owner.md), decision 4). As the superuser, this query shows whether the role has a password and whether its verifier is of the standard form:

  ```sql
  SELECT rolpassword IS NOT NULL AS has_password,
         rolpassword ~ ('^SCRAM-SHA-256[$][1-9][0-9]{0,9}:[A-Za-z0-9+/]{22}=='
                        || '[$][A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$')
           AND CASE WHEN rolpassword ~ '^SCRAM-SHA-256[$][0-9]{1,10}:'
                 THEN split_part(split_part(rolpassword, '$', 2), ':', 1)::bigint <= 2147483647
               END AS standard_form
  FROM pg_authid WHERE rolname = 'onedb_api';
  ```

  Without a password it shows `f` and an empty `standard_form`; with a password, `standard_form` is `t` after the role files.
- **`ANALYZE` in a migration step.** `onedb_owner` owns the database, not the cluster's shared catalogs, so a database-wide `ANALYZE` (or `vacuumdb --analyze-only` without a schema) run as `onedb_owner` warns about every shared catalog it may not analyze. Restrict it to the public schema (`vacuumdb --analyze-only --schema=public`). HD's own schema step runs no `ANALYZE`.

### HD and other callers

- HD mounts its host group's volume read-only at `/certs`. It uses `/certs/tls.crt` and `/certs/tls.key` for its HTTPS listener, `/certs/root_ca.crt` to verify PostgreSQL, and a second certificate of the same host group, `/certs/db-client.crt` and `.key`, as its database client certificate:

  ```yaml
  api:
    environment:
      DB_HOST: postgres.<stack>.test        # a name in PostgreSQL's certificate
      DB_USER: onedb_api                    # the CN of the client certificate
      DB_PASSWORD: ""                       # pg_hba method cert; may stay set while the method is scram-sha-256
      DB_SSL_MODE: verify-full
      DB_SSL_CA: /certs/root_ca.crt
      DB_SSL_CERT: /certs/db-client.crt
      DB_SSL_KEY: /certs/db-client.key
    depends_on:
      api-db-cert:
        condition: service_healthy

  api-db-cert:
    # as api-cert above, plus:
    environment:
      CERT_SUBJECT: onedb_api               # the database role
      CERT_SANS: onedb-api.<stack>.test     # a DNS name the CA's policy allows
      CERT_NAME: db-client
      CERT_OWNER: "1000:1000"               # the user of HD's reference image; api-cert sets it too
    volumes:
      - api_certs:/certs                    # HD's host group's volume
  ```

  HD watches the three files; after a renewal, new work goes to a new connection pool once it has connected, and the previous pool ends when its running queries and transactions are done. No reload command. `/health` reports `database.ssl.mode`, `serverCertificateNotAfter` and `clientCertificateNotAfter`.
- HD refuses to start while `DB_SSL`, the boolean that `DB_SSL_MODE` replaced (removed on 2026-10-23), has a value, so a stack sets `DB_SSL_MODE` only.
- A caller of HD trusts the root its own sidecar bootstrapped: `NODE_EXTRA_CA_CERTS=/certs/root_ca.crt` for Node (including `fetch`), or an explicit `ca` option. Health checks verify the certificate instead of skipping verification.
- **Client certificates of HD's callers.** HD asks for them with `TLS_CLIENT_CERT=optional` or `required` and verifies them against `TLS_CLIENT_CA_FILE`, in the stacks the same `/certs/root_ca.crt` that verifies PostgreSQL. Each caller gets a sidecar in its own host group, with the client id as CN, a DNS SAN the CA's policy allows, and a `CERT_NAME` of its own when it shares the volume with the caller's server certificate:

  ```yaml
  app-api:
    environment:
      HEALTHYDATA_CLIENT_CERT_FILE: /certs/hd-client.crt   # whatever names the caller reads
      HEALTHYDATA_CLIENT_KEY_FILE: /certs/hd-client.key
    volumes:
      - app_api_certs:/certs:ro

  app-api-hd-cert:
    # as api-cert above, plus:
    environment:
      CERT_SUBJECT: <client id>                # the certificateSubject in HD's AUTH_CLIENTS
      CERT_SANS: <client id>.<stack>.test      # a DNS name the CA's policy allows
      CERT_NAME: hd-client
    volumes:
      - app_api_certs:/certs                   # the caller's host group's volume
  ```

  HD's `AUTH_CLIENTS` entry gets `"certificateSubject": "<client id>"`. The sidecar replaces the files on every renewal, and HD checks the validity period per request, so the caller must present the renewed certificate on new connections: read the files when a connection is opened, or watch them and replace the HTTP agent (in Node an undici `Agent` or `https.Agent` with `cert`, `key` and `ca`). An undici `Agent` given to the global `fetch` as `dispatcher` must come from the undici major that the Node version bundles (`process.versions.undici`: 6 for Node 22, 7 for Node 24); a newer major fails with `invalid onRequestStart method`. A connection that outlives its certificate gets `Connection: close` with its `401`. HD's development stack has one such caller, the operator: `client-cert` issues the certificate of `hd-dev`, and the README copies it out for `curl`.
- node-postgres verifies the server certificate against `DB_HOST` when that is a DNS name; a different name (`servername`) takes effect only when `DB_HOST` is an IP address. Before node-postgres 8.23.1, Node checked an IP address without `servername` against `localhost`; since 8.23.1 it checks the IP address. HD checks the name itself whatever the version (`DB_HOST`, or `DB_SSL_SERVERNAME` for an IP address). A consumer that connects to PostgreSQL by IP with node-postgres before 8.23.1 passes the name to verify as `servername`, or checks it itself; otherwise Node accepts a certificate for `localhost`.

### The root on the host

Scripts on the machine that call into the stack need the root too. Export it from the CA after `up`, the equivalent of handing an operator the root certificate, and check it against the pinned fingerprint:

```bash
mkdir -p .pki
docker compose exec -T ca cat certs/root_ca.crt > .pki/root_ca.crt
openssl x509 -in .pki/root_ca.crt -outform der | sha256sum   # equals CA_FINGERPRINT
```

`.pki/` is ignored by Git.

### Inspecting certificates

```bash
docker compose exec api-cert step certificate inspect /certs/tls.crt --short
docker compose exec api-db-cert step certificate inspect /certs/db-client.crt --short
docker compose exec postgres-cert step certificate inspect /certs/tls.crt --short
docker compose logs api-cert api-db-cert postgres-cert   # issue, renewal and reload lines
docker compose exec postgres psql -U onedb -d onedb \
  -c 'SELECT a.usename, a.client_addr, s.ssl, s.version, s.client_dn FROM pg_stat_activity a JOIN pg_stat_ssl s USING (pid) WHERE a.client_addr IS NOT NULL'
```

`client_dn` shows the subject of the client certificate a connection presented (`/CN=onedb_api` for HD, `/CN=onedb_owner` for the schema step).

To verify PostgreSQL's certificate by name, run the database half of the TLS smoke test in HD's host group, with HD's settings and database certificate:

```bash
docker compose run --rm --no-deps -T tools npx tsx scripts/smoke-db-tls.ts
```

It connects as HD does, with `verify-full` against `postgres.hd-dev.test` and HD's client certificate, and checks that PostgreSQL sees TLS and the certificate's subject, that the handshake fails without the stack's root and with PostgreSQL's IP address as `DB_HOST` unless `DB_SSL_SERVERNAME` names the certificate, that the role is refused without the client certificate and without TLS, and what HD's role may not do. The bootstrap superuser cannot check this over TCP: it has no `pg_hba` line there.

### Testing renewal

HD's CI tests the sidecars' own renewal on every change (README, "Continuous integration"). On a running copy of HD's stack, with the root copied to `.pki/root_ca.crt`:

```bash
CERT_DURATION=4m docker compose up -d --wait api postgres-cert
npm run smoke:renewal
```

It waits for the daemons' renewals without forcing one, and checks that each certificate file keeps its owner and mode, that PostgreSQL and HD serve the renewed certificates to new connections and that HD uses its renewed database client certificate. It also checks that a sidecar whose pinned fingerprint is not the CA's refuses to start, and that one whose certificate has expired becomes unhealthy, exits and issues a new one after its restart; for that it replaces the certificate of `client-cert`, so copy that certificate out again afterwards. A stack that copied `issue-and-renew.sh` can test its own sidecars the same way: a missing reload after a renewal shows there, and otherwise only when the first certificate expires, 24 hours after the start.

By hand: set `CERT_DURATION` for the sidecars (in HD's stack: `CERT_DURATION=4m docker compose up -d`, which recreates the sidecars only). The first renewal follows at two thirds of the lifetime, less a random part of at most a twentieth; the sidecar logs `renewed certificate`, PostgreSQL logs `received SIGHUP, reloading configuration files`, HD logs `New database connections use the renewed TLS files` for its client certificate, and new connections get the new certificates while existing ones continue. Remove the variable and run `docker compose up -d` again to return to 24 hours. step-ca dates a certificate one minute back and counts that minute in the lifetime: `CERT_DURATION=4m` gives a certificate of five minutes, its default minimum, which is renewed after 2 minutes and 5 to 20 seconds (`10m`: after about six minutes), and `3m` is refused at issuing. `npm run smoke:tls` forces renewals instead of waiting, with `step ca renew --force`; that runs outside the daemon and so without `after-renew`.

## Hosts in production

The same CA and the same certificates, with systemd instead of sidecars.

*Not exercised:* the commands of this section are for hosts, and neither HD's stack nor its CI runs them as written. The stack's sidecars run the same `step ca bootstrap`, `step ca certificate` and `step ca renew` against the stack's CA (`scripts/pki/issue-and-renew.sh`), and its PostgreSQL takes its `pg_hba.conf` from the same `scripts/pki/pg-hba.sh`; the systemd units, the host paths, `sudo`, `timedatectl` and the reload of a step-ca on a host are not tried.

**The CA.** step-ca runs on its own small host or on the HD host, never on the PostgreSQL host. Every host that renews reaches it on port 9000. Initialise it once with `step ca init` (name, DNS name of the CA host, provisioner, password), run it as a service, and back up its data directory. A certificate policy (below) restricts what it may issue.

**The root key offline.** `step ca init` writes the root key to `secrets/root_ca_key`; step-ca signs with the intermediate key and never needs the root key at runtime. After init, copy `secrets/root_ca_key` to encrypted offline storage (it is already encrypted with the password given at init; keep the two apart), verify the copy, and delete the file from the host. The root key is needed again only to issue a new intermediate certificate, or for a last-resort certificate when the CA cannot be restored (below).

**Issuing on a host**, once per certificate, by the operator or the provisioning tooling:

```bash
step ca bootstrap --ca-url https://ca.<domain>:9000 --fingerprint <fingerprint>
step ca certificate postgres.<domain> /etc/step/certs/postgresql.crt /etc/step/certs/postgresql.key \
  --san postgres.<domain> --provisioner <application> --provisioner-password-file <file>
```

The provisioner password is then removed from the host; renewal does not need it.

**Renewing on a host** with step's `cert-renewer@.service` and `cert-renewer@.timer` templates from the [step-ca renewal documentation](https://smallstep.com/docs/step-ca/renewal/), installed in `/etc/systemd/system`. The timer runs every 15 minutes, the service renews when `step certificate needs-renewal` says so and then runs `systemctl try-reload-or-restart <name>`:

```bash
systemctl enable --now cert-renewer@postgresql.timer
```

with a drop-in `/etc/systemd/system/cert-renewer@postgresql.service.d/override.conf` for the file locations:

```ini
[Service]
Environment=CERT_LOCATION=/etc/step/certs/postgresql.crt \
            KEY_LOCATION=/etc/step/certs/postgresql.key
```

PostgreSQL's unit reloads (`systemctl reload postgresql`), which is what the template does. For HD, add an empty `ExecStartPost=` to the drop-in: HD reloads its certificate itself. The files must be readable by the service's user; for PostgreSQL the key belongs to `postgres` with mode `0600`, set once after issuing (renewal replaces only the certificate).

**pg_hba.conf on the database host:** `API_HOST_CIDR=<HD host>/32 ADMIN_HOST_CIDR=<migration host>/32 PG_HBA_LOCAL_METHOD=peer sh scripts/pki/pg-hba.sh > /etc/postgresql/16/main/pg_hba.conf`, then `systemctl reload postgresql`. Without `ADMIN_HOST_CIDR` the file has no line for `onedb_owner`, and the migration step cannot log in. The firewall allows 5432 only from the same addresses, so a mistake in one of the two does not open the database. Keep the line for `onedb_api` to the OneDB database (`PG_HBA_DATABASE`), as the script writes it: the schema file and the role files take `TEMPORARY` and the large-object functions back from `PUBLIC` in the OneDB database only, and on the cluster's other databases, such as `postgres`, `PUBLIC` keeps them and `CONNECT` ([ADR 0008](../architecture/adr-0008-values-are-erased-by-the-database-owner.md), decision 4).

**Time.** NTP (`chrony` or `systemd-timesyncd`) on every host; `timedatectl` shows `System clock synchronized: yes`. Alert on a drift well below the renewal margin.

**Client certificates of HD's callers on a host:** issue each once with the client id as subject and an allowed DNS name as SAN, `step ca certificate <client id> /etc/step/certs/hd-client.crt /etc/step/certs/hd-client.key --san <client id>.<domain> --provisioner <application> --provisioner-password-file <file>`, readable by the caller's service user, and renew it with `cert-renewer@hd-client.timer`; the drop-in's `ExecStartPost=` reloads the caller when it does not read the files itself. HD's own host needs `TLS_CLIENT_CA_FILE`, the environment's root.

**Database roles on the database host:** once after the schema, as the superuser over the local socket, `sudo -u postgres psql -v ON_ERROR_STOP=1 -d onedb -f "OneDB Owner Role.sql" -f "OneDB API Role.sql"`, again after the schema file was applied by any role other than `onedb_owner`, and once more on a database created before ADR 0008, decision 4 (2026-12-20), as the [appendix](#appendix-volumes-from-before-the-current-layout) says. The migration host or pipeline applies the schema as `onedb_owner` with its own client certificate (`step ca certificate onedb_owner … --san onedb-owner.<domain>`) from `ADMIN_HOST_CIDR`; HD's certificate is `onedb_api`'s.

**HD's database client certificate on a host:** issue it once with the role as subject and an allowed DNS name as SAN, `step ca certificate onedb_api /etc/step/certs/hd-db-client.crt /etc/step/certs/hd-db-client.key --san onedb-api.<domain> --provisioner <application> --provisioner-password-file <file>`, readable by HD's service user, and renew it with `cert-renewer@hd-db-client.timer` and an empty `ExecStartPost=`: HD watches `DB_SSL_CERT` and `DB_SSL_KEY` and moves to a new connection pool by itself.

**Monitoring.** `/health` reports the expiry of HD's certificate (`tls.notAfter`), of the database's (`database.ssl.serverCertificateNotAfter`) and of HD's database client certificate (`database.ssl.clientCertificateNotAfter`). Alert when a certificate has less than six hours left: renewal has then failed for at least two hours.

## Certificate policy

A CA without a policy issues any name to anyone who has the provisioner password. Since client certificates identify HD's callers, each environment's CA has an X.509 policy that allows exactly the names of that environment, so nobody can obtain a certificate for a name of another environment from it, or for a name that no host group of the environment uses.

**What the policy does not do** (a decision in the [index](../architecture/README.md)). It applies to the whole CA, not per requester. Whoever holds the provisioner password can request any name the policy allows, including another client's id of the same environment, for example an application API's host group a certificate for the installer client that holds `shapes:write`. On hosts this is closed by the procedure below: the operator issues each certificate once and removes the provisioner password from the host, and renewal needs only the current certificate, whose names it cannot change. In the Compose stacks every sidecar keeps the password, because it issues a fresh certificate on every start, so there a host group could mint another client's certificate of its own stack. For the disposable test stacks and the previews on one development machine that is accepted. Closing it would take one JWK provisioner per host group, each with its own password and an X.509 template that fixes the subject and SANs, which this pattern does not do yet. A self-hosted step-ca supports policies on the authority level only (provisioner-level policies are a feature of Smallstep's hosted product); with one CA and one provisioner per environment that is the same thing. Without remote management the policy goes into `config/ca.json`, under `authority`:

```json
"authority": {
  "policy": {
    "x509": {
      "allow": {
        "cn": ["healthydata.hd-dev.test", "postgres.hd-dev.test", "onedb_api", "onedb_owner", "hd-dev"],
        "dns": ["healthydata.hd-dev.test", "api", "localhost", "postgres.hd-dev.test", "postgres",
                "onedb-api.hd-dev.test", "onedb-owner.hd-dev.test", "hd-dev.hd-dev.test"]
      }
    }
  },
  "provisioners": [ … ]
}
```

followed by a reload (on a host `systemctl reload step-ca` or SIGHUP to `step-ca`; not exercised). In a Compose stack `scripts/pki/ca-entrypoint.sh` writes it on every start of the CA from two comma-separated lists, `CA_POLICY_ALLOW_CN` and `CA_POLICY_ALLOW_DNS` (the JSON above is what HD's development stack gets); a changed list takes effect when the `ca` container is recreated, which `docker compose up -d` does when its environment changed. With both lists empty the script leaves `ca.json` as it is, so a policy written by hand on a persistent CA stays; for the same reason, emptying the lists does not remove a policy. To remove it from a persistent CA, delete the policy from `ca.json` inside the CA's volume, in the form that `scripts/pki/ca-entrypoint.sh` uses (not on the host: the file holds the provisioner's encrypted key): `docker compose exec ca sh -c 'jq "del(.authority.policy)" config/ca.json > config/ca.json.tmp && mv config/ca.json.tmp config/ca.json'`, then restart the CA with empty lists; not exercised, since HD's stack has its lists in `docker-compose.yml`. A CA from before the policy may have kept the copy of the [appendix](#appendix-volumes-from-before-the-current-layout) instead. Remove the policy before returning to sidecars whose names it does not list, or the CA refuses them. The lists hold every CN and every DNS SAN the stack's sidecars request: server names, database roles with their SANs, and client ids with theirs. In HD's development stack and its CI copy:

- A request with a CN or a DNS SAN outside the lists is refused (`cn name "…" not allowed`, `dns name "…" not allowed`; `step ca certificate` prints `The request was forbidden by the certificate authority: …`). step-ca checks the DNS SANs before the CN, so a request whose CN and SAN are both outside the lists only tests the DNS list; test the CN list with an allowed SAN (`--san`). step-ca checks the policy when it signs a certificate (`step ca certificate`, `/sign`), not when it renews one (`/renew`; in v0.30.2 `renewContext` checks only name constraints, with a TODO for policies). So renewals of every existing certificate continue, also of one whose names a new or narrowed policy no longer allows, and a renewal proves nothing about the policy. After introducing or narrowing a policy, let every sidecar issue afresh (restart them; a sidecar issues a new certificate on every start), so each name meets the policy; the next start of a sidecar whose names are missing from the lists fails at issuing. On hosts the same holds: issue each host's certificates once more as in "Issuing on a host" (with the provisioner password, removed again afterwards), and revoke a certificate whose names the policy no longer allows (`step ca revoke`, see "Recovery"), since its renewals would otherwise go on. `npm run smoke:tls` checks both refusals with `HD_CA_POLICY_REFUSAL_COMMAND`, one command per line.
- A certificate's SANs default to its subject. A client id such as `ehr-api` is a valid DNS name and could go into both lists, but give a client certificate an explicit SAN in the stack's domain instead (`ehr-api.<stack>.test`), as HD's stack does for `hd-dev`, so the DNS list allows no bare single labels beyond service names. A database role such as `onedb_api` is not (the underscore), so its certificate needs an explicit SAN that the policy allows, for example `CERT_SUBJECT=onedb_api` with `CERT_SANS=onedb-api.<stack>.test`; without one the CA refuses it (`cannot parse dns domain`). The CN stays the role name that PostgreSQL's `cert` method compares. HD's development stack issues `CERT_SUBJECT=onedb_api` with `CERT_SANS=onedb-api.hd-dev.test` for HD and `CERT_SUBJECT=onedb_owner` with `CERT_SANS=onedb-owner.hd-dev.test` for the schema step.

Client ids are added to both lists as clients get certificates. HD's development client `hd-dev` has the SAN `hd-dev.hd-dev.test` for the same reason.

## Recovery

- **The CA is down.** Existing certificates keep working until they expire, at most 24 hours after issue and at least 8 hours after the last renewal. The sidecars and timers retry every minute (sidecars) or every 15 minutes (timers). Restore the CA from backup first; do not issue long-lived certificates by hand.
- **Certificates expired while the CA was down.** A renewal cannot replace an expired certificate. The sidecars notice, exit, and issue new certificates once the CA answers again; on hosts, issue them again as in "Issuing on a host" and reload the services.
- **The CA cannot be restored.** Last resort: a certificate issued with the offline root key for the one process that must keep running, revoked (`step ca revoke`) and replaced as soon as a CA runs again. Then initialise a new CA, distribute its fingerprint, and issue every certificate again.
- **A certificate must be retired** (a host or client is decommissioned, a key may have leaked): `step ca revoke <serial>` blocks its renewal; it stops working at its expiry, within 24 hours. The command asks for the provisioner's password; with a revocation token it asks none (`step ca token --revoke <serial>`, then `step ca revoke --token <token> <serial>`, the form that was exercised against the stack).
- **The CA was re-initialised in a stack** (its volume was removed): the sidecars stop on the fingerprint mismatch when `CA_FINGERPRINT` is pinned. Pin the new value and restart the stack. Without a pin they trust the new CA, and every certificate is issued again.
- **The clock was wrong.** Correct it (NTP), then restart the sidecars or run the timers; a certificate issued under a wrong clock may be not yet valid or already expired elsewhere.

## Appendix: volumes from before the current layout

One-time steps for a data volume or a CA volume that was created before a change of the layout above. A step leaves this appendix once no volume from before its date is in use, as a conversion leaves the schema file once every database in use has had it (a decision in the [index](../architecture/README.md)); the known consumers confirm it in the pinned issue [#241](https://github.com/SynArch-NL/HealthyData/issues/241).

- **A data volume from before client certificates (23 October 2026) or from before the database roles (27 October 2026).** Every one in use has been moved; this document at commit `ae4abce` has the steps. Such a volume first needs the conversion of [ADR 0002](../architecture/adr-0002-one-table-per-rdf-term-kind.md), rule 4, without which the schema step refuses it.
- **A data volume from before 27 October 2026** may still have the bootstrap superuser's password of the compose file of its day, `change-me`. Replace it from the secret as in "Database roles", "The bootstrap superuser's password on an existing volume".
- **A database created before [ADR 0008](../architecture/adr-0008-values-are-erased-by-the-database-owner.md), decision 4 (20 December 2026),** a stack's volume or one on a database host, needs the role files once more, from the superuser, as in "Database roles": the API role file takes back from `PUBLIC` the large-object functions that create or write an object, which the `schema` step, as `onedb_owner`, cannot. Then check it, on a stack in `docker compose exec postgres psql -U onedb -d onedb`: `SELECT has_function_privilege('onedb_api', 'pg_catalog.lo_from_bytea(oid, bytea)', 'EXECUTE'), has_database_privilege('onedb_api', current_database(), 'TEMPORARY');` shows `f | f`, the second once the schema file of this version has been applied, which a stack's `schema` step does when the stack starts. `SELECT count(*) FROM pg_largeobject_metadata WHERE lomowner = 'onedb_api'::regrole;` counts the large objects that `onedb_api` created before.
- **A persistent CA from before the certificate policy (24 October 2026)** that has not yet started with a policy: before its first start with the lists, keep a copy of `ca.json` inside its volume, so that the policy can be removed again by restoring it:

  ```bash
  docker compose exec -T ca cp -p config/ca.json config/ca.json.before-policy
  ```

  Not on the host: the file holds the provisioner's encrypted key. Restoring the copy and restarting the CA with empty lists is not exercised. After the first start with the policy, let every sidecar issue afresh, as "Certificate policy" says.
