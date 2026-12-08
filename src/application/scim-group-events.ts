import { domainEventPayloadKind } from "../core/domain-events.js";
import { scimGroupMappingsStream } from "../core/streams.js";
import type { Actor, DomainEvent, NewDomainEvent, TenantId } from "../core/types.js";
import type { EventStore } from "../ports/event-store.js";
import type { IdGenerator } from "../ports/id-generator.js";
import type { DocumentData } from "../core/types.js";
import { systemClock, type Clock } from "../ports/clock.js";

export type ScimGroupMappingEventPayload =
  | {
      readonly kind: "ScimGroupMappingCreated";
      readonly groupId: string;
      readonly displayName: string;
      readonly description?: string;
      readonly roles: readonly string[];
      readonly enabled?: boolean;
    }
  | {
      readonly kind: "ScimGroupMappingUpdated";
      readonly groupId: string;
      readonly description?: string;
      readonly displayName?: string;
      readonly roles?: readonly string[];
      readonly enabled?: boolean;
    }
  | {
      readonly kind: "ScimGroupMappingDisabled";
      readonly groupId: string;
    };

export type ScimGroupMappingPayloadKind = ScimGroupMappingEventPayload["kind"];

export const SCIM_GROUP_MAPPING_PAYLOAD_KINDS = Object.freeze([
  "ScimGroupMappingCreated",
  "ScimGroupMappingUpdated",
  "ScimGroupMappingDisabled"
] as const satisfies readonly ScimGroupMappingPayloadKind[]);

const SCIM_GROUP_MAPPING_PAYLOAD_KIND_SET = new Set<string>(SCIM_GROUP_MAPPING_PAYLOAD_KINDS);

export interface ScimGroupMappingRecord {
  readonly groupId: string;
  readonly displayName: string;
  readonly description?: string;
  readonly roles: readonly string[];
  readonly enabled: boolean;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface ScimGroupMappingState {
  readonly tenantId: TenantId;
  readonly version: number;
  readonly groups: readonly ScimGroupMappingRecord[];
}

export function foldScimGroupMappings(
  tenantId: TenantId,
  events: readonly DomainEvent[]
): ScimGroupMappingState {
  return foldScimGroupMappingsFrom(null, tenantId, events);
}

export function foldScimGroupMappingsFrom(
  initial: ScimGroupMappingState | null,
  tenantId: TenantId,
  events: readonly DomainEvent[]
): ScimGroupMappingState {
  const groups = new Map<string, ScimGroupMappingRecord>();
  let version = initial?.version ?? 0;
  for (const group of initial?.groups ?? []) {
    groups.set(group.groupId, group);
  }
  for (const event of [...events].sort((left, right) => left.sequence - right.sequence)) {
    version = Math.max(version, event.sequence);
    if (!isScimGroupMappingEvent(event)) {
      continue;
    }
    switch (event.payload.kind) {
      case "ScimGroupMappingCreated":
        groups.set(event.payload.groupId, {
          groupId: event.payload.groupId,
          displayName: event.payload.displayName,
          ...(event.payload.description === undefined ? {} : { description: event.payload.description }),
          roles: [...event.payload.roles],
          enabled: event.payload.enabled ?? true,
          createdAt: event.occurredAt,
          updatedAt: event.occurredAt
        });
        break;
      case "ScimGroupMappingUpdated": {
        const current = groups.get(event.payload.groupId);
        if (!current) {
          break;
        }
        groups.set(event.payload.groupId, {
          ...current,
          ...(event.payload.displayName === undefined ? {} : { displayName: event.payload.displayName }),
          ...(event.payload.description === undefined ? {} : { description: event.payload.description }),
          ...(event.payload.roles === undefined ? {} : { roles: [...event.payload.roles] }),
          ...(event.payload.enabled === undefined ? {} : { enabled: event.payload.enabled }),
          updatedAt: event.occurredAt
        });
        break;
      }
      case "ScimGroupMappingDisabled": {
        const current = groups.get(event.payload.groupId);
        if (!current) {
          break;
        }
        groups.set(event.payload.groupId, {
          ...current,
          enabled: false,
          updatedAt: event.occurredAt
        });
        break;
      }
    }
  }
  return {
    tenantId,
    version,
    groups: [...groups.values()].sort((left, right) => left.groupId.localeCompare(right.groupId))
  };
}

export function scimGroupMappingEventType(payload: ScimGroupMappingEventPayload): ScimGroupMappingPayloadKind {
  return payload.kind;
}

export function isScimGroupMappingPayloadKind(kind: string): kind is ScimGroupMappingPayloadKind {
  return SCIM_GROUP_MAPPING_PAYLOAD_KIND_SET.has(kind);
}

function isScimGroupMappingEvent(
  event: DomainEvent
): event is DomainEvent<ScimGroupMappingEventPayload> {
  return isScimGroupMappingPayloadKind(domainEventPayloadKind(event));
}

export async function appendScimGroupMappingEvent(
  events: EventStore,
  input: {
    readonly tenantId: TenantId;
    readonly actor: Actor;
    readonly metadata?: DocumentData | undefined;
    readonly ids: IdGenerator;
    readonly clock: Clock;
    readonly expectedVersion: number;
    readonly payload: ScimGroupMappingEventPayload;
  }
): Promise<readonly DomainEvent<ScimGroupMappingEventPayload>[]> {
  const stream = scimGroupMappingsStream(input.tenantId);
  return await events.append(stream, input.expectedVersion, [
    {
      id: input.ids.next("evt_"),
      tenantId: input.tenantId,
      stream,
      type: scimGroupMappingEventType(input.payload),
      doctype: "__ScimGroupMappings",
      documentName: "catalog",
      actorId: input.actor.id,
      occurredAt: input.clock.now(),
      payload: input.payload,
      metadata: input.metadata ?? {}
    } satisfies NewDomainEvent<ScimGroupMappingEventPayload>
  ]) as readonly DomainEvent<ScimGroupMappingEventPayload>[];
}

export function scimGroupMappingEvent(
  input: {
    readonly tenantId: TenantId;
    readonly actor: Actor;
    readonly metadata?: DocumentData | undefined;
    readonly ids: IdGenerator;
    readonly clock: Clock;
    readonly payload: ScimGroupMappingEventPayload;
  }
): NewDomainEvent<ScimGroupMappingEventPayload> {
  const stream = scimGroupMappingsStream(input.tenantId);
  return {
    id: input.ids.next("evt_"),
    tenantId: input.tenantId,
    stream,
    type: scimGroupMappingEventType(input.payload),
    doctype: "__ScimGroupMappings",
    documentName: "catalog",
    actorId: input.actor.id,
    occurredAt: input.clock.now(),
    payload: input.payload,
    metadata: input.metadata ?? {}
  };
}

declare module "../core/types.js" {
  interface DomainEventPayloadMap {
    readonly ScimGroupMappingCreated: Extract<
      ScimGroupMappingEventPayload,
      { readonly kind: "ScimGroupMappingCreated" }
    >;
    readonly ScimGroupMappingUpdated: Extract<
      ScimGroupMappingEventPayload,
      { readonly kind: "ScimGroupMappingUpdated" }
    >;
    readonly ScimGroupMappingDisabled: Extract<
      ScimGroupMappingEventPayload,
      { readonly kind: "ScimGroupMappingDisabled" }
    >;
  }
}
