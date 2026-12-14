# ADR 0007: HD is licensed under the AGPL, version 3 only

- Status: accepted (2026-12-14)
- Date: 2026-12-14
- Related: [`LICENSE`](../../LICENSE), README ("Licence"), `package.json`, [#197](https://github.com/SynArch-NL/HealthyData/issues/197)

## Context

The repository had no licence, so nobody but the copyright holder could use, change or host HD. The goal is that nobody makes a closed product of HD, while anyone may host it and sell services around it. HD is a network service: its clients reach it over HTTPS, and it is used by hosting it, not by handing out copies.

## Decision

HD is licensed under the GNU Affero General Public License, version 3 only (SPDX `AGPL-3.0-only`). `LICENSE` holds the unmodified text of the licence, `package.json` declares it, and the README names it with the copyright holder, SynArch.

## Consequences

- Whoever runs a modified HD and lets users interact with it over a network has to offer those users the source of that version (section 13 of the licence). Hosting an unmodified HD brings no such duty.
- The users who interact with HD over a network are services, not people (ADR 0001). Whether the end users of an application in front of a modified HD count as such users is not settled, so whoever runs a modified HD only behind their own application may owe its source to nobody. No open-source licence closes that case; whoever offers a modified HD to the applications of others owes them its source.
- Whoever conveys a copy of HD, or of a work based on it, does so under the same licence, with its source.
- The clients of HD reach it over HTTP and are separate programs. Their licence is their own; this decision does not change it.
- `-only`: a later version of the AGPL published by the Free Software Foundation does not change the terms. Moving to such a version would be a new decision that supersedes this one, and it needs the consent of everyone who then holds copyright in HD: contributions come in under `AGPL-3.0-only` as well, and HD names no proxy who may accept a later version (section 14).
- The production dependencies are under licences that are compatible with the AGPL: MIT, ISC, Apache-2.0, BSD-2-Clause and BSD-3-Clause (among which `negotiate`'s FreeBSD licence), 0BSD, BlueOak-1.0.0, PSF-2.0 (`argparse`), and `spark-md5` under its MIT option. A new production dependency keeps that fit (AGENTS.md, "Rules").
- The repository stays private for now. Making it public is a separate decision.

## Options considered

- **MIT or Apache-2.0.** Permissive: they allow a closed fork, also as a hosted service. Not chosen.
- **GPL-3.0.** Its obligations follow distribution, and hosting is not distribution, so a closed hosted fork stays possible. Not chosen.
- **EUPL-1.2.** It covers access over a network too, but its compatibility clause lets a combination with code under a listed licence (such as the GPL, the MPL, the LGPL or the EPL) go out under that licence, without the network clause. Not chosen.
- **A source-available licence (BSL, FSL).** It forbids others to offer HD as a service (the BSL beyond its additional use grant, the FSL as a competing use), which is not the goal, and it becomes open source only after its change date. Not chosen.
- **`AGPL-3.0-or-later`.** It would let anyone use HD under the terms of a later version of the licence, written by a third party, instead. Not chosen.
- **No licence.** It leaves the question open until a publication. Not chosen.
