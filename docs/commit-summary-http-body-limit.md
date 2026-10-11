# Commit summary: configurable HTTP body limit

## Scope

A transactional generic triple batch could exceed the default Fastify body limit of 1 MiB. The request was then rejected before processing or storage started, but came back as `500`.

## Changes

- `HTTP_BODY_LIMIT_BYTES` is a generic HealthyData configuration option with a default of 8 MiB and an upper bound of 64 MiB.
- The Fastify adapter uses this limit for all HTTP routes, without domain- or client-specific exceptions.
- A Fastify error with a valid HTTP status, including a request body that is too large, keeps that status in the uniform error response; a body that is too large therefore returns `413`.

## Validation

- Contract test for the default configuration and a batch-sized body above 1 MiB.
- Contract test for `413` when the limit is exceeded.
- Typecheck and a targeted HealthyData contract test performed.
