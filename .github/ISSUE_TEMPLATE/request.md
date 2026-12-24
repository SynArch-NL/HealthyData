---
name: Request from a consumer
about: An application that uses HD needs a change, a fix or an answer about the contract
title: 'Request: '
labels: request
---

<!--
For an application that uses HD ("Requests from consumers" in AGENTS.md says what happens with it).

This issue is public. Write in English. Use synthetic data only, and leave out secrets, tokens,
personal data and details of an environment, such as names of machines and users, addresses and ports.
A security weakness does not belong here: report it in private, with "Report a vulnerability" on the
security page of this repository.
-->

- **Kind:** bug | feature | contract question | documentation
- **Urgency:** blocks work now | needed by a date or milestone | nice to have

## Need

What the consumer needs from HD, and why. Describe the behaviour, not a solution.

## Current behaviour

What happens today, with a minimal reproduction: the request (method, route, body) and the response (status, body), or the relevant part of a log. Name the commit of HD it was seen on.

## Expected behaviour

What should happen instead, as concrete as possible: status codes, the shape of the response, limits.

## Workaround in the consumer

What the consumer does meanwhile, if anything, and what that costs.

## Acceptance criteria

How the consumer will check that the change works, such as a test, a smoke step or a comparison of the OpenAPI document.

## Constraints

Deadlines, related work in the consumer, and what the consumer depends on that must stay as it is.
