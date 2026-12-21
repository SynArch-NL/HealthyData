# Applying the role files keeps the password verifier of `onedb_api` to the standard form (#288)

## Summary

With the `pg_hba` method `cert` the role `onedb_api` has no password; where `pg_hba.conf` asks for `scram-sha-256`, the operator sets one, and PostgreSQL keeps its verifier in the catalog (`pg_authid`). Every role may set its own password, also as a verifier it made itself, and no privilege takes that away. `sql/OneDB API Role.sql` now keeps the verifier of `onedb_api` to the standard SCRAM-SHA-256 form, the one that PostgreSQL and libpq make from a password: it removes a verifier of any other form, with a `NOTICE` that tells the operator to set the password again where `pg_hba.conf` asks for one, and leaves a standard verifier as it is. [ADR 0008](../architecture/adr-0008-values-are-erased-by-the-database-owner.md), decision 4, names the check, and `docs/operations/pki.md` says how to set the password and has a query that shows whether the role has one and whether its verifier is of the standard form.

## Changes included

- `sql/OneDB API Role.sql`, after the reset of the role's settings: a `DO` block that reads the verifier of `onedb_api` from `pg_authid` and, when the role has one that does not match `SCRAM-SHA-256$<iterations>:<salt>$<StoredKey>:<ServerKey>` with an iteration count of up to 10 digits without leading zeros, a salt of 16 bytes and keys of 32 bytes in base64, raises a `NOTICE` and runs `ALTER ROLE onedb_api PASSWORD NULL`. Without a password it does nothing. When the role that applies the file may not read `pg_authid`, the block catches `insufficient_privilege`, raises a `NOTICE` that the check needs a superuser, and the file goes on. The header of the file no longer says that the role has no password: it has none with the method `cert`, and the operator sets one where `pg_hba.conf` asks for `scram-sha-256`.
- `tests/onedb-roles.e2e-spec.ts`: as the superuser, the test sets four verifiers that are not of the standard form, checks that PostgreSQL keeps each as it is given, applies the role files, and expects no password. They are:
  - a SCRAM-SHA-256 verifier with a salt of 32 bytes;
  - one with a character before it;
  - one with an iteration count above 2,147,483,647;
  - an MD5 verifier.

  It then sets a password under `scram_iterations` of 4,096, 7 and 600,000, and expects each verifier PostgreSQL makes to stay. The `finally` rolls back a failed role file, resets `scram_iterations` and removes the password.
- ADR 0008, decision 4: a paragraph on the check, after the one on the settings, with the standard form, why an MD5 verifier and another salt length are not kept, the order of the role files and the operator's password, and the `NOTICE` for a role that is not a superuser. The status, the related issues, the consequence on the tests, and the row in the decision index.
- `docs/operations/pki.md`, "Database roles": that `onedb_api` has a password where `pg_hba.conf` asks for `scram-sha-256`, how the superuser sets it (psql's `\password onedb_api` or `ALTER ROLE … PASSWORD`, under the default `password_encryption = scram-sha-256`), what the role file removes, and the query.

## Verification

- The standard form was checked against PostgreSQL 16.15: the verifiers that the server makes from a password (`ALTER ROLE … PASSWORD`) and that libpq makes (psql's `\password`, through `PQencryptPasswordConn`), with 4096 and with 600,000 iterations, match it, and the role file keeps both. PostgreSQL keeps, as it is given, a SCRAM-SHA-256 verifier with a salt of 1, 17, 18 or 32 bytes, with an iteration count of `0`, `+4096`, `0004096` or 11 digits, and an MD5 verifier; the form matches none of them. A salt without its padding is not taken as a verifier: PostgreSQL makes a verifier from it as from a password.
- That an MD5 verifier does not work with `scram-sha-256`: a role with an MD5 verifier and the right password is refused over a `scram-sha-256` line of `pg_hba.conf` (`User "…" does not have a valid SCRAM secret.`), and logs in once the same password is set as a SCRAM-SHA-256 verifier. A verifier with a salt of 32 bytes logs in over the same line.
- Applied as a role that is not a superuser, with `CREATEROLE` and membership in `onedb_owner`, in a transaction that was rolled back, with the large-object functions granted to `PUBLIC` again as on a managed PostgreSQL and an MD5 verifier on `onedb_api`: the file succeeds, with the `NOTICE` that the check needs a superuser and the warnings of the large-object `REVOKE`, and the verifier stays. The same file applied as the superuser in that transaction removes it, with its `NOTICE`.
- The query of `docs/operations/pki.md` was run as the superuser: `f` and an empty `standard_form` without a password, `t | t` with a standard verifier, `t | f` with an MD5 verifier and with a verifier whose iteration count is above 2,147,483,647.
- The new test fails without its change: with the role file of the base branch it finds the verifier with the long salt after the role files. A form that accepts a salt of any length, one that accepts an MD5 verifier, and a block that removes every verifier each fail it. After the review, three more mutations fail it too: the form without its `^`, an iteration count fixed at `4096`, and the form without the bound on the iteration count.
- `npm run check:format`, `npm run typecheck`, `npm run build`, `npm run check:build`, `npm run check:documents`, `npm test` against a disposable PostgreSQL 16 (117 files, 2,038 tests after the merge of `main`) and `npm run check:mutations` (16 of 16 mutations rejected) pass.
- Own review on the pull request: two reviewers, for correctness and tests and for security and documents, and an agent that tried to refute each finding. Eight P3s, all fixed:
  - the form took iteration counts above 2,147,483,647, the largest that PostgreSQL makes; the role file and the query of `pki.md` now bound it;
  - the `NOTICE` came before the `ALTER ROLE`, and the text said that only a superuser may read `pg_authid`, where the members of `pg_read_all_data` may too; the `NOTICE` now follows the `ALTER ROLE`, and the texts name a role that may not read `pg_authid` or not alter `onedb_api`;
  - three mutations of the form passed the test; it has three more cases;
  - the ADR did not say why the check is there; it now says that the catalog lies outside the tables and the erasure procedure, and that the check bounds the form and the size of a verifier, not who set it;
  - `pki.md` offered `ALTER ROLE … PASSWORD` without saying that it sends the password itself, which the server log can keep;
  - `pki.md` did not say that HD's PostgreSQL client refuses SCRAM above 100,000 iterations;
  - `pki.md` named `onedb_api` as the one role with a password, where `onedb_owner` has one too with `PG_HBA_OWNER_METHOD=scram-sha-256`;
  - this note gave the count of the tests from before the merge of `main`.

## Remarks

- **The length of the salt.** PostgreSQL also accepts a SCRAM-SHA-256 verifier with a salt of another length. Both PostgreSQL and libpq make a salt of 16 bytes, and those are what the procedures in `docs/operations/pki.md` use, so the role file keeps only that length: a fixed length keeps the verifier to the form and the size those procedures give it. A verifier from a tool that makes another length is removed, with the `NOTICE`, and the operator sets the password again with one of those procedures.
- **The last character of each base64 value.** The form checks the length of the salt and of the keys, not that the bits that the last base64 character of each leaves unused are zero, as PostgreSQL's encoder writes them. PostgreSQL decodes either way, so the form keeps such a verifier.
- **No stack sets the password of `onedb_api`.** HD's stack runs with the method `cert` (`PG_HBA_API_METHOD: cert`, `DB_PASSWORD: ""`), and neither HD, the init scripts, the compose file nor the scripts set a password of the role. Where an operator chooses `scram-sha-256`, they set it by hand, before or after the role files: a verifier of the standard form stays either way.
- Not included, as the issue says: refusing such a password when it is set, which needs a server extension.
