import { badRequest, conflict, notFound } from "../core/errors.js";
import { normalizeRoleName } from "../core/roles.js";
import { scimGroupMappingsStream } from "../core/streams.js";
import type { Actor, DocumentData, TenantId } from "../core/types.js";
import type { EventStore } from "../ports/event-store.js";
import { cryptoIdGenerator, type IdGenerator } from "../ports/id-generator.js";
import { systemClock, type Clock } from "../ports/clock.js";
import {
  appendScimGroupMappingEvent,
  foldScimGroupMappings,
  foldScimGroupMappingsFrom,
  type ScimGroupMappingRecord,
  type ScimGroupMappingState
} from "./scim-group-events.js";

export interface ScimGroupMappingServiceOptions {
  readonly events: EventStore;
  readonly ids?: IdGenerator;
  readonly clock?: Clock;
}

export interface CreateScimGroupMappingCommand {
  readonly actor: Actor;
  readonly groupId: string;
  readonly displayName: string;
  readonly description?: string;
  readonly roles: readonly string[];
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

  constructor(options: ScimGroupMappingServiceOptions) {
    this.events = options.events;
    this.ids = options.ids ?? cryptoIdGenerator;
    this.clock = options.clock ?? systemClock;
  }

  async create(command: CreateScimGroupMappingCommand): Promise<ScimGroupMappingRecord> {
    const tenantId = command.tenantId ?? command.actor.tenantId ?? "default";
    const state = await this.stateFor(tenantId);
    ensureScimGroupMappingDoesNotExist(state, command.groupId);
    ensureScimGroupDisplayNameAvailable(state, command.groupId, command.displayName);
    const roles = uniqueRoles(command.roles);
    if (roles.length === 0) {
      throw badRequest("SCIM group mapping requires at least one role");
    }
    const saved = await appendScimGroupMappingEvent(this.events, {
      tenantId,
      actor: command.actor,
      metadata: command.metadata,
      ids: this.ids,
      clock: this.clock,
      expectedVersion: state.version,
      payload: {
        kind: "ScimGroupMappingCreated",
        groupId: normalizeRequiredScimGroupText(command.groupId, "SCIM group id"),
        displayName: normalizeRequiredScimGroupText(command.displayName, "SCIM group displayName"),
        ...(command.description === undefined ? {} : { description: command.description }),
        roles
      }
    });
    const group = foldScimGroupMappingsFrom(state, tenantId, saved).groups
      .find((record) => record.groupId === command.groupId);
    if (!group) {
      throw notFound(`SCIM group '${command.groupId}' was not found`);
    }
    return group;
  }

  async update(command: UpdateScimGroupMappingCommand): Promise<ScimGroupMappingRecord> {
    const tenantId = command.tenantId ?? command.actor.tenantId ?? "default";
    const state = await this.stateFor(tenantId);
    const current = existingScimGroupMapping(state, command.groupId);
    if (
      command.displayName !== undefined &&
      command.displayName !== current.displayName
    ) {
      ensureScimGroupDisplayNameAvailable(state, current.groupId, command.displayName);
    }
    const roles = command.roles === undefined ? undefined : uniqueRoles(command.roles);
    if (roles !== undefined && roles.length === 0) {
      throw badRequest("SCIM group mapping requires at least one role");
    }
    const saved = await appendScimGroupMappingEvent(this.events, {
      tenantId,
      actor: command.actor,
      metadata: command.metadata,
      ids: this.ids,
      clock: this.clock,
      expectedVersion: state.version,
      payload: {
        kind: "ScimGroupMappingUpdated",
        groupId: current.groupId,
        ...(command.description === undefined ? {} : { description: command.description }),
        ...(command.displayName === undefined ? {} : { displayName: normalizeRequiredScimGroupText(command.displayName, "SCIM group displayName") }),
        ...(roles === undefined ? {} : { roles }),
        ...(command.enabled === undefined ? {} : { enabled: command.enabled })
      }
    });
    const group = foldScimGroupMappingsFrom(state, tenantId, saved).groups
      .find((record) => record.groupId === current.groupId);
    if (!group) {
      throw notFound(`SCIM group '${current.groupId}' was not found`);
    }
    return group;
  }

  async get(actor: Actor, groupId: string, tenantId?: TenantId): Promise<ScimGroupMappingRecord> {
    const resolvedTenantId = tenantId ?? actor.tenantId ?? "default";
    return existingScimGroupMapping(await this.stateFor(resolvedTenantId), groupId);
  }

  async list(actor: Actor, tenantId?: TenantId): Promise<ScimGroupMappingState> {
    const resolvedTenantId = tenantId ?? actor.tenantId ?? "default";
    return this.stateFor(resolvedTenantId);
  }

  private async stateFor(tenantId: TenantId): Promise<ScimGroupMappingState> {
    return foldScimGroupMappings(
      tenantId,
      await this.events.readStream(scimGroupMappingsStream(tenantId))
    );
  }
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
