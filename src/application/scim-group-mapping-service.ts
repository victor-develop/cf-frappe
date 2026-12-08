import { badRequest, conflict, notFound, permissionDenied } from "../core/errors.js";
import { DEFAULT_TENANT_ID, SYSTEM_MANAGER_ROLE } from "../core/types.js";
import { normalizeRoleName } from "../core/roles.js";
import { scimGroupMappingsStream } from "../core/streams.js";
import type { Actor, DocumentData, TenantId } from "../core/types.js";
import type { DomainEvent } from "../core/types.js";
import type { ScimGroupMappingEventPayload } from "./scim-group-events.js";
import type { EventStore } from "../ports/event-store.js";
import type { EventAppendBatchEntry } from "../ports/event-store.js";
import type { ScimAtomicStore } from "../ports/scim-atomic-store.js";
import { cryptoIdGenerator, type IdGenerator } from "../ports/id-generator.js";
import { systemClock, type Clock } from "../ports/clock.js";
import {
  appendScimGroupMappingEvent,
  foldScimGroupMappings,
  foldScimGroupMappingsFrom,
  scimGroupMappingEvent,
  type ScimGroupMappingRecord,
  type ScimGroupMappingState
} from "./scim-group-events.js";

export interface ScimGroupMappingServiceOptions {
  readonly events: EventStore;
  readonly ids?: IdGenerator;
  readonly clock?: Clock;
  readonly adminRoles?: readonly string[];
  readonly atomicStore?: ScimAtomicStore;
}

export interface CreateScimGroupMappingCommand {
  readonly actor: Actor;
  readonly groupId: string;
  readonly displayName: string;
  readonly description?: string;
  readonly roles: readonly string[];
  readonly enabled?: boolean;
  readonly tenantId?: TenantId;
  readonly metadata?: DocumentData;
}

export interface UpdateScimGroupMappingCommand {
  readonly actor: Actor;
  readonly groupId: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly roles?: readonly string[];
  readonly enabled?: boolean;
  readonly tenantId?: TenantId;
  readonly metadata?: DocumentData;
}

export class ScimGroupMappingService {
  private readonly events: EventStore;
  private readonly ids: IdGenerator;
  private readonly clock: Clock;
  private readonly adminRoles: readonly string[];
  private readonly atomicStore: ScimAtomicStore | undefined;

  constructor(options: ScimGroupMappingServiceOptions) {
    this.events = options.events;
    this.ids = options.ids ?? cryptoIdGenerator;
    this.clock = options.clock ?? systemClock;
    this.adminRoles = options.adminRoles ?? [SYSTEM_MANAGER_ROLE];
    this.atomicStore = options.atomicStore;
  }

  async create(
    command: CreateScimGroupMappingCommand,
    options?: { readonly events?: readonly EventAppendBatchEntry[] }
  ): Promise<ScimGroupMappingRecord> {
    const tenantId = resolveScimGroupTenant(command.actor, this.adminRoles, command.tenantId);
    const state = await this.stateFor(tenantId);
    ensureScimGroupMappingDoesNotExist(state, command.groupId);
    ensureScimGroupDisplayNameAvailable(state, command.groupId, command.displayName);
    const roles = uniqueRoles(command.roles);
    if (roles.length === 0) {
      throw badRequest("SCIM group mapping requires at least one role");
    }
    const saved = await this.appendMappingEvent({
      tenantId,
      actor: command.actor,
      metadata: command.metadata,
      expectedVersion: state.version,
      payload: {
        kind: "ScimGroupMappingCreated",
        groupId: normalizeRequiredScimGroupText(command.groupId, "SCIM group id"),
        displayName: normalizeRequiredScimGroupText(command.displayName, "SCIM group displayName"),
        ...(command.description === undefined ? {} : { description: command.description }),
        roles,
        ...(command.enabled === undefined ? {} : { enabled: command.enabled })
      }
    }, options?.events);
    const group = foldScimGroupMappingsFrom(state, tenantId, saved).groups
      .find((record) => record.groupId === command.groupId);
    if (!group) {
      throw notFound(`SCIM group '${command.groupId}' was not found`);
    }
    return group;
  }

  async disable(
    command: {
    readonly actor: Actor;
    readonly groupId: string;
    readonly tenantId?: TenantId;
    readonly metadata?: DocumentData;
    },
    options?: { readonly events?: readonly EventAppendBatchEntry[] }
  ): Promise<ScimGroupMappingRecord> {
    const tenantId = resolveScimGroupTenant(command.actor, this.adminRoles, command.tenantId);
    const state = await this.stateFor(tenantId);
    const current = existingScimGroupMapping(state, command.groupId);
    if (!current.enabled) {
      return current;
    }
    const saved = await this.appendMappingEvent({
      tenantId,
      actor: command.actor,
      metadata: command.metadata,
      expectedVersion: state.version,
      payload: {
        kind: "ScimGroupMappingDisabled",
        groupId: current.groupId
      }
    }, options?.events);
    const group = foldScimGroupMappingsFrom(state, tenantId, saved).groups
      .find((record) => record.groupId === current.groupId);
    if (!group) {
      throw notFound(`SCIM group '${current.groupId}' was not found`);
    }
    return group;
  }

  async update(
    command: UpdateScimGroupMappingCommand,
    options?: { readonly events?: readonly EventAppendBatchEntry[] }
  ): Promise<ScimGroupMappingRecord> {
    const tenantId = resolveScimGroupTenant(command.actor, this.adminRoles, command.tenantId);
    const state = await this.stateFor(tenantId);
    const current = existingScimGroupMapping(state, command.groupId);
    const roles = command.roles === undefined ? undefined : uniqueRoles(command.roles);
    if (roles !== undefined && roles.length === 0) {
      throw badRequest("SCIM group mapping requires at least one role");
    }
    const nextDisplayName = command.displayName === undefined ? undefined : normalizeRequiredScimGroupText(command.displayName, "SCIM group displayName");
    if (nextDisplayName !== undefined && nextDisplayName !== current.displayName) {
      ensureScimGroupDisplayNameAvailable(state, current.groupId, nextDisplayName);
    }
    const description = command.description;
    const enabled = command.enabled;
    if (
      (nextDisplayName === undefined || nextDisplayName === current.displayName) &&
      (description === undefined || description === current.description) &&
      (roles === undefined || roleSetsEqual(roles, current.roles)) &&
      (enabled === undefined || enabled === current.enabled)
    ) {
      if ((options?.events?.length ?? 0) === 0) {
        return current;
      }
      if (this.atomicStore === undefined) {
        throw notFound("SCIM transactional event store is not configured");
      }
      await this.atomicStore.commit({ events: options?.events ?? [], operations: [] });
      return current;
    }
    const saved = await this.appendMappingEvent({
      tenantId,
      actor: command.actor,
      metadata: command.metadata,
      expectedVersion: state.version,
      payload: {
        kind: "ScimGroupMappingUpdated",
        groupId: current.groupId,
        ...(nextDisplayName === undefined ? {} : { displayName: nextDisplayName }),
        ...(description === undefined ? {} : { description }),
        ...(roles === undefined ? {} : { roles }),
        ...(command.enabled === undefined ? {} : { enabled: command.enabled })
      }
    }, options?.events);
    const group = foldScimGroupMappingsFrom(state, tenantId, saved).groups
      .find((record) => record.groupId === current.groupId);
    if (!group) {
      throw notFound(`SCIM group '${current.groupId}' was not found`);
    }
    return group;
  }

  async get(actor: Actor, groupId: string, tenantId?: TenantId): Promise<ScimGroupMappingRecord> {
    const resolvedTenantId = resolveScimGroupTenant(actor, this.adminRoles, tenantId);
    return existingScimGroupMapping(await this.stateFor(resolvedTenantId), groupId);
  }

  async list(actor: Actor, tenantId?: TenantId): Promise<ScimGroupMappingState> {
    const resolvedTenantId = resolveScimGroupTenant(actor, this.adminRoles, tenantId);
    return this.stateFor(resolvedTenantId);
  }

  private async appendMappingEvent(
    input: {
      readonly tenantId: TenantId;
      readonly actor: Actor;
      readonly metadata?: DocumentData | undefined;
      readonly expectedVersion: number;
      readonly payload: ScimGroupMappingEventPayload;
    },
    additionalEvents?: readonly EventAppendBatchEntry[]
  ): Promise<readonly DomainEvent<ScimGroupMappingEventPayload>[]> {
    const event = scimGroupMappingEvent({
      tenantId: input.tenantId,
      actor: input.actor,
      metadata: input.metadata,
      ids: this.ids,
      clock: this.clock,
      payload: input.payload
    });
    if ((additionalEvents?.length ?? 0) === 0) {
      return appendScimGroupMappingEvent(this.events, {
        tenantId: input.tenantId,
        actor: input.actor,
        metadata: input.metadata,
        ids: this.ids,
        clock: this.clock,
        expectedVersion: input.expectedVersion,
        payload: input.payload
      });
    }
    if (this.atomicStore === undefined) {
      throw notFound("SCIM transactional event store is not configured");
    }
    const saved = await this.atomicStore.commit({
      events: [
        {
          stream: event.stream,
          expectedVersion: input.expectedVersion,
          events: [event]
        },
        ...additionalEvents!
      ],
      operations: []
    }) as readonly DomainEvent<ScimGroupMappingEventPayload>[];
    return saved;
  }

  private async stateFor(tenantId: TenantId): Promise<ScimGroupMappingState> {
    return foldScimGroupMappings(
      tenantId,
      await this.events.readStream(scimGroupMappingsStream(tenantId))
    );
  }
}

function roleSetsEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((role, index) => role === right[index]);
}

function resolveScimGroupTenant(
  actor: Actor,
  adminRoles: readonly string[],
  explicitTenantId: TenantId | undefined
): TenantId {
  if (!adminRoles.some((role) => actor.roles.includes(role))) {
    throw permissionDenied(`Actor '${actor.id}' cannot manage SCIM group mappings`);
  }
  const actorTenantId = actor.tenantId ?? DEFAULT_TENANT_ID;
  const tenantId = explicitTenantId ?? actorTenantId;
  if (tenantId !== actorTenantId) {
    throw permissionDenied(`Actor '${actor.id}' cannot manage SCIM group mappings for tenant '${tenantId}'`);
  }
  return tenantId;
}

function existingScimGroupMapping(state: ScimGroupMappingState, groupId: string): ScimGroupMappingRecord {
  const group = state.groups.find((record) => record.groupId === groupId);
  if (!group) {
    throw notFound(`SCIM group '${groupId}' was not found`);
  }
  return group;
}

function ensureScimGroupMappingDoesNotExist(state: ScimGroupMappingState, groupId: string): void {
  if (state.groups.some((record) => record.groupId === groupId)) {
    throw conflict(`SCIM group '${groupId}' already exists`);
  }
}

function ensureScimGroupDisplayNameAvailable(
  state: ScimGroupMappingState,
  groupId: string,
  displayName: string
): void {
  if (state.groups.some((record) => record.displayName === displayName && record.groupId !== groupId)) {
    throw conflict(`SCIM group displayName '${displayName}' is already used by another group`);
  }
}

function uniqueRoles(roles: readonly string[]): readonly string[] {
  return [...new Set(roles.map(normalizeRoleName).filter((role) => role.length > 0))];
}

function normalizeRequiredScimGroupText(value: string, label: string): string {
  const normalized = value.trim();
  if (normalized.length === 0) {
    throw badRequest(`${label} is required`);
  }
  return normalized;
}
