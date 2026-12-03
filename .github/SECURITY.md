# Security policy

## Reporting a vulnerability

Do not open a public issue for a security problem.

Report it privately to the repository owner, [@seregatipich](https://github.com/seregatipich):

- Preferred: **Security** tab of the repository, **Report a vulnerability** (GitHub private vulnerability reporting; available when the repository owner has enabled it).
- Otherwise: message the owner through the contact details on the GitHub profile and ask for a private channel before sending details.

Include what is affected (component, route, commit), how to reproduce it, the impact you observed, and any logs. Do not include real credentials, player data or a copy of a production database.

You will get an acknowledgement as soon as the owner sees the report; there is no fixed response-time commitment. A confirmed vulnerability is fixed on `dev`, promoted to `master`, and disclosed after the fix is on the stand.

## Supported versions

There are no numbered releases yet. Only the two long-lived branches receive fixes:

| Branch | Role | Fixes |
|---|---|---|
| `dev` | integration branch, deployed to the development stand on every push | yes, fixes land here first |
| `master` | verified branch, fast-forwarded from `dev`, source of future production releases | yes, by promotion of the `dev` fix |

Older commits and feature branches are not supported.

## Scope and further reading

This repository is the web frontend only; the API, the database and the host privileges live in garnison-backend, so a report about those goes to that repository. The browser-side hardening (CSP with a per-request nonce, security headers, no raw `fetch`) is described in [web configuration](../docs/components/web/configuration.md#security-headers-and-csp). Dependency advisories are covered by the vulnerability scans in the `ci` workflow ([ci.md](../docs/development/ci.md)).
