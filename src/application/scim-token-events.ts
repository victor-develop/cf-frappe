import { domainEventPayloadKind } from "../core/domain-events.js";
import { scimTokenAuditStream } from "../core/streams.js";
import type { Actor, DocumentData, DomainEvent, NewDomainEvent, TenantId } from "../core/types.js";
import type { EventStore } from "../ports/event-store.js";
import type { IdGenerator } from "../ports/id-generator.js";
import type { Clock } from "../ports/clock.js";
import { isDocumentConflictError } from "./concurrency-policy.js";

export type ScimTokenAuditEventPayload =
  | {
      readonly kind: "ScimTokenIssued";
      readonly tokenId: string;
      readonly name: string;
      readonly expiresAt?: string;
    }
  | {
      readonly kind: "ScimTokenRevoked";
      readonly tokenId: string;
    };

export type ScimTokenAuditPayloadKind = ScimTokenAuditEventPayload["kind"];

export const SCIM_TOKEN_AUDIT_PAYLOAD_KINDS = Object.freeze([
  "ScimTokenIssued",
  "ScimTokenRevoked"
] as const satisfies readonly ScimTokenAuditPayloadKind[]);

const SCIM_TOKEN_AUDIT_PAYLOAD_KIND_SET = new Set<string>(SCIM_TOKEN_AUDIT_PAYLOAD_KINDS);

export function scimTokenAuditEventType(payload: ScimTokenAuditEventPayload): ScimTokenAuditPayloadKind {
  return payload.kind;
}

export function isScimTokenAuditPayloadKind(kind: string): kind is ScimTokenAuditPayloadKind {
  return SCIM_TOKEN_AUDIT_PAYLOAD_KIND_SET.has(kind);
}

export async function appendScimTokenAuditEvent(
  events: EventStore,
  input: {
    readonly tenantId: TenantId;
    readonly actor: Actor;
    readonly metadata?: DocumentData | undefined;
    readonly ids: IdGenerator;
    readonly clock: Clock;
    readonly payload: ScimTokenAuditEventPayload;
  }
): Promise<void> {
  const stream = scimTokenAuditStream(input.tenantId);
  let attempts = 0;
  for (;;) {
    const currentVersion = await events.currentVersion(stream);
    try {
      await events.append(stream, currentVersion, [
        {
          id: input.ids.next("evt_"),
          tenantId: input.tenantId,
          stream,
          type: scimTokenAuditEventType(input.payload),
          doctype: "__ScimTokenAudit",
          documentName: "tokens",
          actorId: input.actor.id,
          occurredAt: input.clock.now(),
          payload: input.payload,
          metadata: input.metadata ?? {}
        } satisfies NewDomainEvent<ScimTokenAuditEventPayload>
      ]);
      return;
    } catch (error) {
      if (!isDocumentConflictError(error) || attempts >= 2) {
        throw error;
      }
      attempts += 1;
    }
  }
}

export function scimTokenAuditEvent(
  input: {
    readonly tenantId: TenantId;
    readonly actor: Actor;
    readonly metadata?: DocumentData | undefined;
    readonly ids: IdGenerator;
    readonly clock: Clock;
    readonly payload: ScimTokenAuditEventPayload;
  }
): NewDomainEvent<ScimTokenAuditEventPayload> {
  const stream = scimTokenAuditStream(input.tenantId);
  return {
    id: input.ids.next("evt_"),
    tenantId: input.tenantId,
    stream,
    type: scimTokenAuditEventType(input.payload),
    doctype: "__ScimTokenAudit",
    documentName: "tokens",
    actorId: input.actor.id,
    occurredAt: input.clock.now(),
    payload: input.payload,
    metadata: input.metadata ?? {}
  };
}

export function isScimTokenAuditEvent(
  event: DomainEvent
): event is DomainEvent<ScimTokenAuditEventPayload> {
  return isScimTokenAuditPayloadKind(domainEventPayloadKind(event));
}

declare module "../core/types.js" {
  interface DomainEventPayloadMap {
    readonly ScimTokenIssued: Extract<
      ScimTokenAuditEventPayload,
      { readonly kind: "ScimTokenIssued" }
    >;
    readonly ScimTokenRevoked: Extract<
      ScimTokenAuditEventPayload,
      { readonly kind: "ScimTokenRevoked" }
    >;
  }
}
