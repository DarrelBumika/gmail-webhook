# PRD: Gmail Webhook Backend

Dec 6, 2026 · @Darrell

## Overview

This backend receives Gmail change notifications through Pub/Sub and records new inbox messages in near real time.

**Problem:** Gmail cannot call an arbitrary webhook directly, and frequent polling wastes requests while adding delay.

## Goals

The targets below are proposed and need confirmation.

| Goal | Target |
| --- | --- |
| Fast processing | 95% of new messages stored within 30 seconds |
| No lost messages | 100% recovered by the next sync, within 15 minutes |
| No duplicates | Each Gmail message stored once per mailbox |
| Continuous watch | Zero expired watches on active mailboxes |

## Users and scope

The assumed primary user is a developer who connects their own Gmail accounts and forwards new mail events to another app.

| In scope for v1 | Out of scope for v1 |
| --- | --- |
| Google OAuth connection with read-only access | Sending, replying or deleting mail |
| Inbox new message events | Attachment download and storage |
| Sender, subject, date and snippet | Full body storage |
| Forwarding events to one webhook URL per mailbox | Web dashboard |
| Up to 100 test users | Public launch with Google verification |

## User stories

- As a developer, I can connect a Gmail account so its new mail is tracked.
- As a developer, I can set a target URL so my app receives each new message event.
- As a developer, I can disconnect an account so tracking stops and its tokens are removed.
- As an operator, I can see failed deliveries so I can retry them.

## Functional requirements

| ID | Requirement | Priority | Acceptance criteria |
| --- | --- | --- | --- |
| FR1 | Connect mailbox with OAuth | Must | Refresh token saved encrypted and watch started |
| FR2 | Receive Pub/Sub push | Must | Invalid token returns 401 |
| FR3 | Sync history | Must | All pages read and last history ID saved after success |
| FR4 | Store message metadata | Must | Unique on mailbox and Gmail message ID |
| FR5 | Renew watches | Must | Each active mailbox renewed daily |
| FR6 | Fallback sync | Must | Runs every 15 minutes |
| FR7 | Recover stale history ID | Must | A 404 triggers a resync of mail since the last successful sync |
| FR8 | Forward events | Should | Signed POST, retried up to 5 times with backoff |
| FR9 | Disconnect mailbox | Must | Watch stopped, token revoked and deleted |
| FR10 | List and retry failed deliveries | Could | Operator can resend a failed event |

## Non-functional requirements

- **Security:** HTTPS only, tokens encrypted at rest, secrets kept out of the repository and logs.
- **Performance:** The push endpoint acknowledges within 2 seconds after queuing the job.
- **Reliability:** Jobs survive restarts, and one mailbox syncs one job at a time.
- **Observability:** Logs and counts for pushes, sync errors, delivery failures and watch expiry.
- **Privacy:** Store metadata only, and delete it when a mailbox is disconnected.

## Architecture

Proposed stack: TypeScript, Express, PostgreSQL, and a Redis-backed queue (BullMQ).

1. Pub/Sub posts to the API.
2. The API verifies the token and queues a sync job.
3. A worker reads Gmail history and stores new messages.
4. A delivery job forwards each event to the target URL.
5. A scheduler renews watches and runs fallback syncs.

## Data model

| Table | Key fields |
| --- | --- |
| mailboxes | id, owner\_id, email, encrypted\_refresh\_token, history\_id, watch\_expires\_at, last\_synced\_at, target\_url, status |
| messages | id, mailbox\_id, gmail\_message\_id, sender, subject, snippet, received\_at |
| deliveries | id, message\_id, status, attempts, last\_error, next\_retry\_at |

## API

| Method and path | Purpose | Auth |
| --- | --- | --- |
| GET /auth/google | Start OAuth | API key or session |
| GET /auth/google/callback | Save tokens and start watch | OAuth state |
| POST /webhook/gmail | Receive Pub/Sub push | Pub/Sub JWT |
| GET /mailboxes | List mailboxes and status | API key |
| PATCH /mailboxes/:id | Set target URL | API key |
| DELETE /mailboxes/:id | Disconnect | API key |
| POST /deliveries/:id/retry | Retry a delivery | API key |
| GET /health | Health check | None |

## Milestones

Estimates assume one developer.

| Milestone | Delivers | Estimate |
| --- | --- | --- |
| M1 Connect and receive | FR1, FR2 | 1 week |
| M2 Sync and store | FR3, FR4, FR7 | 1 week |
| M3 Reliability | FR5, FR6, FR9, queue | 1 week |
| M4 Forwarding and release | FR8, FR10, monitoring, deployment | 1 week |

## Risks

| Risk | Mitigation |
| --- | --- |
| Refresh tokens expire after 7 days in Testing status | Prompt reconnection, plan publishing and verification |
| Google verification delays a public launch | Keep v1 to test users |
| Notifications delayed or dropped ([Gmail guide](https://developers.google.com/workspace/gmail/api/guides/push)) | Fallback sync |
| Token leak | Encryption, least privilege scope, revocation |
| Target URL abused to reach internal services | Allow public HTTPS addresses only |

## Open questions

- [ ] Is this for personal use or a multi-user product?
- [ ] What consumes the forwarded events?
- [ ] Is full email body needed?
- [ ] Where will it be hosted?
- [ ] How long should message metadata be kept?
