import { D1ScimAtomicStore } from "../../src";
import { createTestD1, frameworkSchema } from "../d1-engine.js";
import { now } from "../helpers";
import { userAccountEvent } from "../../src/application/user-account-events.js";
import { userAccountCreatedPayload } from "../../src/application/user-account-events.js";
import { userAccountsStream } from "../../src";

describe("D1ScimAtomicStore", () => {
  it("commits SCIM events and row operations in one D1 batch", async () => {
    const d1 = createTestD1({ schema: frameworkSchema() });
    const store = new D1ScimAtomicStore(d1.database);
    const stream = userAccountsStream("acme", "owner@example.com");
    const event = userAccountEvent({
      id: "evt_1",
      tenantId: "acme",
      stream,
      actorId: "scim",
      occurredAt: now,
      payload: userAccountCreatedPayload({
        userId: "owner@example.com",
        roles: ["User"],
        enabled: true
      }),
      metadata: {}
    });

    const saved = await store.commit({
      events: [
        {
          stream,
          expectedVersion: 0,
          events: [event]
        }
      ],
      operations: [
        {
          kind: "ScimExternalIdClaim",
          tenantId: "acme",
          externalId: "external-1",
          userId: "owner@example.com",
          createdAt: now
        },
        {
          kind: "ScimTokenPut",
          record: {
            tenantId: "acme",
            tokenId: "token-1",
            tokenHash: "hash:secret",
            name: "Okta",
            createdAt: now
          }
        }
      ]
    });

    expect(saved).toHaveLength(1);
    await expect(d1.database
      .prepare("SELECT user_id FROM cf_frappe_scim_external_ids WHERE external_id = ?")
      .bind("external-1")
      .first<{ user_id: string }>()).resolves.toMatchObject({ user_id: "owner@example.com" });
    await expect(d1.database
      .prepare("SELECT name FROM cf_frappe_scim_tokens WHERE token_id = ?")
      .bind("token-1")
      .first<{ name: string }>()).resolves.toMatchObject({ name: "Okta" });
  });

  it("rejects conflicting externalId claims without saving the event", async () => {
    const d1 = createTestD1({ schema: frameworkSchema() });
    const store = new D1ScimAtomicStore(d1.database);
    const stream = userAccountsStream("acme", "owner@example.com");
    const createEvent = (id: string) => userAccountEvent({
      id,
      tenantId: "acme",
      stream,
      actorId: "scim",
      occurredAt: now,
      payload: userAccountCreatedPayload({
        userId: "owner@example.com",
        roles: ["User"],
        enabled: true
      }),
      metadata: {}
    });
    await store.commit({
      events: [{ stream, expectedVersion: 0, events: [createEvent("evt_1")] }],
      operations: [
        {
          kind: "ScimExternalIdClaim",
          tenantId: "acme",
          externalId: "conflict",
          userId: "owner@example.com",
          createdAt: now
        }
      ]
    });

    await expect(store.commit({
      events: [{ stream, expectedVersion: 1, events: [createEvent("evt_2")] }],
      operations: [
        {
          kind: "ScimExternalIdClaim",
          tenantId: "acme",
          externalId: "conflict",
          userId: "other@example.com",
          createdAt: now
        }
      ]
    })).rejects.toMatchObject({ status: 409 });
    await expect(d1.database
      .prepare("SELECT user_id FROM cf_frappe_scim_external_ids WHERE external_id = ?")
      .bind("conflict")
      .first<{ user_id: string }>()).resolves.toMatchObject({ user_id: "owner@example.com" });
    await expect(d1.database
      .prepare("SELECT COUNT(*) AS count FROM cf_frappe_events WHERE stream = ?")
      .bind(stream)
      .first<{ count: number }>()).resolves.toMatchObject({ count: 1 });
  });
});
