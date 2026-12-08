import { badRequest, conflict, notFound, validationFailed } from "../core/errors.js";
import { DEFAULT_TENANT_ID, type Actor, type DocumentData, type ValidationIssue } from "../core/types.js";
import type { UserAccount } from "../core/user-accounts.js";
import type { UserAccountService } from "./user-account-service.js";
import type { RoleService } from "./role-service.js";
import type { ScimGroupMappingService } from "./scim-group-mapping-service.js";
import type { ScimGroupMappingRecord } from "./scim-group-events.js";
import type { UserRoleValidator } from "./user-role-validator.js";
import type { ScimAtomicOperation, ScimAtomicStore } from "../ports/scim-atomic-store.js";
import type { ScimExternalIdStore } from "../ports/scim-external-id-store.js";
import {
  applyScimUserPatch,
  parseScimGroup,
  parseScimGroupPatch,
  parseScimUser,
  parseScimPatch,
  SCIM_PROVIDER_SUBJECT_PREFIX,
  scimExternalId,
  scimUserFilterMatches,
  scimGroupFilterMatches,
  scimGroupResource,
  scimUserResource,
  type ScimGroupMember,
  type ScimGroupPatch,
  type ScimGroupResource,
  type ScimGroupWrite,
  type ScimListOptions,
  type ScimUserPatch,
  type ScimUserResource,
  type ScimUserWrite
} from "./scim-policy.js";
import { normalizeRequiredScimText } from "./scim-token-service.js";

export const SCIM_PROVIDER = "scim";

export interface ScimServiceOptions {
  readonly users: UserAccountService;
  readonly roles: RoleService;
  readonly mappings: ScimGroupMappingService;
  readonly roleValidator: UserRoleValidator;
  readonly externalIds: ScimExternalIdStore;
  readonly atomicStore: ScimAtomicStore;
}

export interface ScimUserList {
  readonly tenantId: string;
  readonly totalResults: number;
  readonly users: readonly ScimUserResource[];
}

export interface ScimGroupList {
  readonly totalResults: number;
  readonly groups: readonly ScimGroupResource[];
}

interface ScimMembershipChange {
  readonly userId: string;
  readonly expectedVersion: number;
  readonly roles: readonly string[];
}

export class ScimService {
  private readonly users: UserAccountService;
  private readonly roles: RoleService;
  private readonly mappings: ScimGroupMappingService;
  private readonly roleValidator: UserRoleValidator;
  private readonly externalIds: ScimExternalIdStore;
  private readonly atomicStore: ScimAtomicStore;

  constructor(options: ScimServiceOptions) {
    this.users = options.users;
    this.roles = options.roles;
    this.mappings = options.mappings;
    this.roleValidator = options.roleValidator;
    this.externalIds = options.externalIds;
    this.atomicStore = options.atomicStore;
  }

  private externalIdTransaction(
    tenantId: string,
    userId: string,
    nextExternalId: string | undefined,
    previousExternalId: string | undefined
  ): {
    readonly store: ScimAtomicStore;
    readonly operations: readonly ScimAtomicOperation[];
  } | undefined {
    const operations: ScimAtomicOperation[] = [];
    if (nextExternalId !== undefined && nextExternalId !== previousExternalId) {
      operations.push({
        kind: "ScimExternalIdClaim",
        tenantId,
        externalId: nextExternalId,
        userId,
        createdAt: new Date().toISOString()
      });
    }
    if (previousExternalId !== undefined && (nextExternalId === undefined || nextExternalId !== previousExternalId)) {
      operations.push({
        kind: "ScimExternalIdRelease",
        tenantId,
        externalId: previousExternalId,
        userId
      });
    }
    if (operations.length === 0) {
      return undefined;
    }
    return { store: this.atomicStore, operations };
  }

  async createUser(options: {
    readonly actor: Actor;
    readonly resource: unknown;
    readonly tenantId?: string;
    readonly location: string;
    readonly metadata?: DocumentData | undefined;
  }): Promise<ScimUserResource> {
    const write = parseScimUser(options.resource);
    const externalId = externalIdForWrite(write);
    const userId = write.userName ?? externalId;
    if (userId === undefined) {
      throw conflict("SCIM user requires userName or externalId");
    }
    const tenantId = await this.resolveTenantId(options.actor, options.tenantId);
    await this.ensureUserAvailable(options.actor, userId, externalId, tenantId);
    const roles = write.roles ?? ["User"];
    await this.validateRoles(options.actor, tenantId, roles);
    const account = await this.syncAccount(options.actor, {
      userId,
      roles,
      ...(write.email === undefined || write.email === null ? {} : { email: write.email }),
      ...(externalId === undefined ? {} : { externalId }),
      active: write.active ?? true
    }, options.tenantId, options.metadata, this.externalIdTransaction(tenantId, userId, externalId, undefined));
    return scimUserResource(account, scimExternalId(account, externalId), options.location);
  }

  async getUser(options: {
    readonly actor: Actor;
    readonly userId: string;
    readonly tenantId?: string;
    readonly location: string;
  }): Promise<ScimUserResource> {
    const account = await this.findAccount(options.actor, options.userId, options.tenantId);
    return scimUserResource(account, scimExternalId(account), options.location);
  }

  async listUsers(options: {
    readonly actor: Actor;
    readonly tenantId?: string;
    readonly filter?: string;
    readonly page: ScimListOptions;
    readonly location: (userId: string) => string;
  }): Promise<ScimUserList> {
    const list = await this.users.list(options.actor, options.tenantId);
    const resources = list.accounts
      .map((account) => scimUserResource(account, scimExternalId(account), options.location(account.userId)))
      .filter((resource) => scimUserFilterMatches(resource, options.filter));
    const offset = Math.min(options.page.startIndex - 1, resources.length);
    const users = resources.slice(offset, offset + options.page.count);
    return { tenantId: list.tenantId, totalResults: resources.length, users };
  }

  async replaceUser(options: {
    readonly actor: Actor;
    readonly userId: string;
    readonly resource: unknown;
    readonly tenantId?: string;
    readonly location: string;
    readonly metadata?: DocumentData | undefined;
  }): Promise<ScimUserResource> {
    const write = parseScimUser(options.resource);
    const currentState = await this.optionalAccount(options.actor, options.userId, options.tenantId);
    const tenantId = await this.resolveTenantId(options.actor, options.tenantId);
    const externalId = externalIdForWrite(
      write,
      currentState === undefined ? undefined : scimExternalId(currentState)
    );
    if (currentState === undefined) {
      const userId = write.userName ?? externalId ?? options.userId;
      await this.ensureUserAvailable(options.actor, userId, externalId, options.tenantId);
      const roles = write.roles ?? ["User"];
      await this.validateRoles(options.actor, options.tenantId, roles);
      const account = await this.syncAccount(options.actor, {
        userId,
        roles,
        ...(write.email === undefined || write.email === null ? {} : { email: write.email }),
        ...(externalId === undefined ? {} : { externalId }),
        active: write.active ?? true
      }, options.tenantId, options.metadata, this.externalIdTransaction(tenantId, userId, externalId, undefined));
      return scimUserResource(account, scimExternalId(account, externalId), options.location);
    }
    await this.ensureUserNameImmutable(write, currentState);
    const previousExternalId = scimExternalId(currentState);
    const changedExternalId = externalId !== undefined && externalId !== previousExternalId;
    await this.ensureExternalIdAvailable(options.actor, externalId, currentState.userId, options.tenantId);
    const roles = write.roles ?? currentState.roles;
    await this.validateRoles(options.actor, options.tenantId, roles);
    const syncedAccount = await this.syncAccount(options.actor, {
      userId: currentState.userId,
      roles,
      ...(write.email === undefined || write.email === null ? {} : { email: write.email }),
      ...(externalId === undefined ? {} : { externalId })
    }, options.tenantId, options.metadata, this.externalIdTransaction(
      options.tenantId ?? currentState.tenantId,
      currentState.userId,
      externalId,
      previousExternalId
    ));
    let account = await this.changeAccountEnabled(
      options.actor,
      syncedAccount,
      currentState.enabled,
      write.active ?? currentState.enabled,
      options.tenantId,
      options.metadata
    );
    account = await this.clearAccountEmail(
      options.actor,
      account,
      write.email,
      options.tenantId,
      options.metadata
    );
    return scimUserResource(account, scimExternalId(account, externalId), options.location);
  }

  async patchUser(options: {
    readonly actor: Actor;
    readonly userId: string;
    readonly patch: unknown;
    readonly tenantId?: string;
    readonly location: string;
    readonly metadata?: DocumentData | undefined;
  }): Promise<ScimUserResource> {
    const patches = parseScimPatch(options.patch);
    const current = await this.findAccount(options.actor, options.userId, options.tenantId);
    const currentResource = scimUserResource(current, scimExternalId(current), options.location);
    const write = applyScimUserPatch(currentResource, patches);
    await this.ensureUserNameImmutable(write, current);
    const previousExternalId = scimExternalId(current);
    const changedExternalId = write.externalId !== undefined && write.externalId !== previousExternalId;
    await this.ensureExternalIdAvailable(options.actor, write.externalId, current.userId, options.tenantId);
    const roles = write.roles ?? current.roles;
    await this.validateRoles(options.actor, options.tenantId, roles);
    const syncedAccount = await this.syncAccount(options.actor, {
      userId: current.userId,
      ...(roles === undefined ? {} : { roles }),
      ...(write.email === undefined || write.email === null ? {} : { email: write.email }),
      ...(write.externalId === undefined ? {} : { externalId: write.externalId })
    }, options.tenantId, options.metadata, this.externalIdTransaction(
      options.tenantId ?? current.tenantId,
      current.userId,
      write.externalId,
      previousExternalId
    ));
    let account = await this.changeAccountEnabled(
      options.actor,
      syncedAccount,
      current.enabled,
      write.active ?? current.enabled,
      options.tenantId,
      options.metadata
    );
    account = await this.clearAccountEmail(
      options.actor,
      account,
      write.email,
      options.tenantId,
      options.metadata
    );
    return scimUserResource(account, scimExternalId(account, write.externalId), options.location);
  }

  async deleteUser(options: {
    readonly actor: Actor;
    readonly userId: string;
    readonly tenantId?: string;
    readonly metadata?: DocumentData;
  }): Promise<void> {
    const account = await this.findAccount(options.actor, options.userId, options.tenantId);
    await this.users.disable({
      actor: options.actor,
      userId: account.userId,
      ...(options.tenantId === undefined ? {} : { tenantId: options.tenantId }),
      ...(options.metadata === undefined ? {} : { metadata: options.metadata })
    });
  }

  async createGroup(options: {
    readonly actor: Actor;
    readonly resource: unknown;
    readonly tenantId?: string;
    readonly location: string;
    readonly metadata?: DocumentData;
  }): Promise<ScimGroupResource> {
    const write = parseScimGroup(options.resource);
    const displayName = normalizeRequiredScimText(write.displayName, "SCIM group displayName");
    const groupId = scimGroupId(displayName);
    const existing = await this.optionalGroup(options.actor, groupId, options.tenantId);
    if (existing !== undefined) {
      return this.groupResource(existing, options.actor, options.tenantId, options.location);
    }
    const roles = write.roles ?? [displayName];
    await this.validateRoles(options.actor, options.tenantId, roles);
    const membership = await this.prepareMembershipEvents({
      actor: options.actor,
      mapping: {
        groupId,
        displayName,
        roles,
        enabled: write.enabled ?? true
      },
      currentMembers: [],
      addMembers: [],
      removeMembers: [],
      ...(write.members === undefined ? {} : { replaceMembers: write.members }),
      ...(options.tenantId === undefined ? {} : { tenantId: options.tenantId }),
      ...(options.metadata === undefined ? {} : { metadata: options.metadata })
    });
    const mapping = await this.mappings.create({
      actor: options.actor,
      groupId,
      displayName,
      ...(write.description === undefined ? {} : { description: write.description }),
      roles,
      ...(write.enabled === undefined ? {} : { enabled: write.enabled }),
      ...(options.tenantId === undefined ? {} : { tenantId: options.tenantId }),
      ...(options.metadata === undefined ? {} : { metadata: options.metadata })
    }, { events: membership.entries });
    return this.groupResource(mapping, options.actor, options.tenantId, options.location);
  }

  async getGroup(options: {
    readonly actor: Actor;
    readonly groupId: string;
    readonly tenantId?: string;
    readonly location: string;
  }): Promise<ScimGroupResource> {
    const mapping = await this.mappings.get(options.actor, options.groupId, options.tenantId);
    return this.groupResource(mapping, options.actor, options.tenantId, options.location);
  }

  async listGroups(options: {
    readonly actor: Actor;
    readonly tenantId?: string;
    readonly filter?: string;
    readonly page: ScimListOptions;
    readonly location: (groupId: string) => string;
  }): Promise<ScimGroupList> {
    const state = await this.mappings.list(options.actor, options.tenantId);
    const accounts = (await this.users.list(options.actor, options.tenantId)).accounts;
    const resources: ScimGroupResource[] = [];
    for (const mapping of state.groups) {
      const resource = await this.groupResource(
        mapping,
        options.actor,
        options.tenantId,
        options.location(mapping.groupId),
        accounts
      );
      if (scimGroupFilterMatches(resource, options.filter)) {
        resources.push(resource);
      }
    }
    const offset = Math.min(options.page.startIndex - 1, resources.length);
    const groups = resources.slice(offset, offset + options.page.count);
    return { totalResults: resources.length, groups };
  }

  async replaceGroup(options: {
    readonly actor: Actor;
    readonly groupId: string;
    readonly resource: unknown;
    readonly tenantId?: string;
    readonly location: string;
    readonly metadata?: DocumentData;
  }): Promise<ScimGroupResource> {
    const write = parseScimGroup(options.resource);
    const mapping = await this.mappings.get(options.actor, options.groupId, options.tenantId);
    const roles = write.roles ?? mapping.roles;
    if (write.roles !== undefined) {
      await this.validateRoles(options.actor, options.tenantId, roles);
    }
    const currentMembers = await this.groupMembers(mapping, await this.accounts(options.actor, options.tenantId));
    const membership = await this.prepareMembershipEvents({
      actor: options.actor,
      mapping: { ...mapping, roles },
      currentMembers,
      addMembers: [],
      removeMembers: [],
      ...(write.members === undefined ? {} : { replaceMembers: write.members }),
      ...(options.tenantId === undefined ? {} : { tenantId: options.tenantId }),
      ...(options.metadata === undefined ? {} : { metadata: options.metadata })
    });
    const updated = await this.mappings.update({
      actor: options.actor,
      groupId: mapping.groupId,
      ...(write.displayName === undefined ? {} : { displayName: write.displayName }),
      ...(write.description === undefined ? {} : { description: write.description }),
      ...(write.roles === undefined ? {} : { roles: write.roles }),
      ...(write.enabled === undefined ? {} : { enabled: write.enabled }),
      ...(options.tenantId === undefined ? {} : { tenantId: options.tenantId }),
      ...(options.metadata === undefined ? {} : { metadata: options.metadata })
    }, { events: membership.entries });
    return this.groupResource(updated, options.actor, options.tenantId, options.location);
  }

  async patchGroup(options: {
    readonly actor: Actor;
    readonly groupId: string;
    readonly patch: unknown;
    readonly tenantId?: string;
    readonly location: string;
    readonly metadata?: DocumentData;
  }): Promise<ScimGroupResource> {
    const mapping = await this.mappings.get(options.actor, options.groupId, options.tenantId);
    const current = await this.groupResource(mapping, options.actor, options.tenantId, options.location);
    const patch = parseScimGroupPatch(current, options.patch);
    const roles = patch.roles ?? mapping.roles;
    if (patch.roles !== undefined) {
      await this.validateRoles(options.actor, options.tenantId, roles);
    }
    const currentMembers = await this.groupMembers(mapping, await this.accounts(options.actor, options.tenantId));
    const membership = await this.prepareMembershipEvents({
      actor: options.actor,
      mapping: { ...mapping, roles },
      currentMembers,
      addMembers: patch.addMembers,
      removeMembers: patch.removeMembers,
      ...(patch.replaceMembers === undefined ? {} : { replaceMembers: patch.replaceMembers }),
      ...(options.tenantId === undefined ? {} : { tenantId: options.tenantId }),
      ...(options.metadata === undefined ? {} : { metadata: options.metadata })
    });
    const updated = await this.mappings.update({
      actor: options.actor,
      groupId: mapping.groupId,
      ...(patch.displayName === undefined ? {} : { displayName: patch.displayName }),
      ...(patch.description === undefined ? {} : { description: patch.description }),
      ...(patch.roles === undefined ? {} : { roles: patch.roles }),
      ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
      ...(options.tenantId === undefined ? {} : { tenantId: options.tenantId }),
      ...(options.metadata === undefined ? {} : { metadata: options.metadata })
    }, { events: membership.entries });
    return this.groupResource(updated, options.actor, options.tenantId, options.location);
  }

  async deleteGroup(options: {
    readonly actor: Actor;
    readonly groupId: string;
    readonly tenantId?: string;
    readonly metadata?: DocumentData;
  }): Promise<void> {
    const mapping = await this.mappings.get(options.actor, options.groupId, options.tenantId);
    await this.mappings.disable({
      actor: options.actor,
      groupId: mapping.groupId,
      ...(options.tenantId === undefined ? {} : { tenantId: options.tenantId }),
      ...(options.metadata === undefined ? {} : { metadata: options.metadata })
    });
  }

  private async groupResource(
    mapping: ScimGroupMappingRecord,
    actor: Actor,
    tenantId: string | undefined,
    location: string,
    accounts?: readonly UserAccount[]
  ): Promise<ScimGroupResource> {
    const memberAccounts = accounts ?? await this.accounts(actor, tenantId);
    const members = memberAccounts
      .filter((account) => mapping.roles.some((role) => account.roles.includes(role)))
      .map((account) => this.member(account));
    return scimGroupResource(mapping, location, members);
  }

  private async groupMembers(
    mapping: ScimGroupMappingRecord,
    accounts: readonly UserAccount[]
  ): Promise<readonly ScimGroupMember[]> {
    return accounts
      .filter((account) => mapping.roles.some((role) => account.roles.includes(role)))
      .map((account) => this.member(account));
  }

  private member(account: UserAccount): ScimGroupMember {
    return {
      value: account.userId,
      ...(account.email === undefined ? {} : { display: account.email })
    };
  }

  private async accounts(actor: Actor, tenantId?: string): Promise<readonly UserAccount[]> {
    return (await this.users.list(actor, tenantId)).accounts;
  }

  private async planMembership(options: {
    readonly actor: Actor;
    readonly mapping: ScimGroupMappingRecord;
    readonly currentMembers: readonly ScimGroupMember[];
    readonly addMembers: readonly string[];
    readonly removeMembers: readonly string[];
    readonly replaceMembers?: readonly string[];
    readonly tenantId?: string;
  }): Promise<readonly ScimMembershipChange[]> {
    const targetMembers = new Set(
      options.replaceMembers ??
        [...options.currentMembers.map((member) => member.value), ...options.addMembers]
    );
    for (const member of options.removeMembers) {
      targetMembers.delete(member);
    }
    const accounts = await this.accounts(options.actor, options.tenantId);
    const changes: ScimMembershipChange[] = [];
    const touchedUsers = new Set([...targetMembers, ...options.removeMembers]);
    for (const userId of touchedUsers) {
      const account = accounts.find((candidate) => candidate.userId === userId);
      if (!account) {
        throw notFound(`User account '${userId}' was not found`);
      }
      const isMember = options.mapping.roles.some((role) => account.roles.includes(role));
      const shouldBeMember = targetMembers.has(userId);
      const roles = shouldBeMember
        ? [...new Set([...account.roles, ...options.mapping.roles])]
        : account.roles.filter((role) => !options.mapping.roles.includes(role));
      if (!shouldBeMember && !isMember) {
        continue;
      }
      if (roles.length === 0) {
        throw badRequest(`User '${userId}' must keep at least one role`);
      }
      await this.validateRoles(options.actor, options.tenantId, roles);
      changes.push({
        userId: account.userId,
        expectedVersion: account.version,
        roles
      });
    }
    return changes;
  }

  private async prepareMembershipEvents(options: {
    readonly actor: Actor;
    readonly mapping: ScimGroupMappingRecord;
    readonly currentMembers: readonly ScimGroupMember[];
    readonly addMembers: readonly string[];
    readonly removeMembers: readonly string[];
    readonly replaceMembers?: readonly string[];
    readonly tenantId?: string;
    readonly metadata?: DocumentData;
  }): Promise<{
    readonly entries: readonly import("../ports/event-store.js").EventAppendBatchEntry[];
  }> {
    const changes = await this.planMembership(options);
    const prepared = await this.users.prepareRoleChanges({
      actor: options.actor,
      changes,
      ...(options.tenantId === undefined ? {} : { tenantId: options.tenantId }),
      ...(options.metadata === undefined ? {} : { metadata: options.metadata })
    });
    return { entries: prepared.entries };
  }

  private async applyMembership(
    actor: Actor,
    changes: readonly ScimMembershipChange[],
    metadata: DocumentData | undefined,
    tenantId?: string
  ): Promise<void> {
    await this.users.applyRoleChanges({
      actor,
      changes,
      ...(tenantId === undefined ? {} : { tenantId }),
      ...(metadata === undefined ? {} : { metadata: metadata })
    });
  }

  private async optionalGroup(
    actor: Actor,
    groupId: string,
    tenantId?: string
  ): Promise<ScimGroupMappingRecord | undefined> {
    try {
      return await this.mappings.get(actor, groupId, tenantId);
    } catch (error) {
      if (isNotFound(error)) {
        return undefined;
      }
      throw error;
    }
  }

  private async ensureUserAvailable(
    actor: Actor,
    userId: string,
    externalId: string | undefined,
    tenantId?: string
  ): Promise<void> {
    const accounts = await this.accounts(actor, tenantId);
    if (accounts.some((account) => account.userId === userId)) {
      throw conflict(`User account '${userId}' already exists`);
    }
    await this.ensureExternalIdAvailable(actor, externalId, userId, tenantId);
  }

  private async ensureExternalIdAvailable(
    actor: Actor,
    externalId: string | undefined,
    userId: string,
    tenantId?: string
  ): Promise<void> {
    if (externalId === undefined) {
      return;
    }
    const accounts = await this.accounts(actor, tenantId);
    const existing = accounts
      .map((account) => ({ account, externalId: scimExternalId(account) }))
      .find((item) => item.externalId === externalId);
    if (existing !== undefined && existing.account.userId !== userId) {
      throw conflict(`SCIM externalId '${externalId}' is already mapped to another user`);
    }
  }

  private actorFor(tenantId?: string): Actor {
    return {
      id: "scim",
      roles: ["System Manager"],
      ...(tenantId === undefined ? {} : { tenantId })
    };
  }

  private async ensureUserNameImmutable(
    write: ScimUserWrite,
    current: UserAccount
  ): Promise<void> {
    if (write.userName !== undefined && write.userName !== current.userId) {
      throw conflict("SCIM userName cannot change the immutable user id");
    }
  }

  private async validateRoles(
    actor: Actor,
    tenantId: string | undefined,
    roles: readonly string[]
  ): Promise<void> {
    const resolvedTenantId = await this.resolveTenantId(actor, tenantId);
    try {
      await this.roleValidator.validateRoles({ tenantId: resolvedTenantId, roles });
    } catch (error) {
      throw validationFailed(validationIssues(error, roles));
    }
  }

  private async resolveTenantId(actor: Actor, tenantId?: string): Promise<string> {
    return tenantId ?? actor.tenantId ?? "default";
  }

  private async findAccount(
    actor: Actor,
    userIdOrExternalId: string,
    tenantId?: string
  ): Promise<UserAccount> {
    const accounts = await this.accounts(actor, tenantId);
    const account = accounts.find((candidate) =>
      candidate.userId === userIdOrExternalId || scimExternalId(candidate) === userIdOrExternalId
    );
    if (account === undefined) {
      throw notFound(`User account '${userIdOrExternalId}' was not found`);
    }
    return account;
  }

  private async optionalAccount(
    actor: Actor,
    userId: string,
    tenantId?: string
  ): Promise<UserAccount | undefined> {
    try {
      return await this.users.get(actor, userId, tenantId);
    } catch (error) {
      if (isNotFound(error)) {
        return undefined;
      }
      throw error;
    }
  }

  private async claimExternalId(tenantId: string, externalId: string, userId: string): Promise<void> {
    const result = await this.externalIds.claim({
      tenantId,
      externalId,
      userId,
      createdAt: new Date().toISOString()
    });
    if (!result.claimed) {
      throw conflict(`SCIM externalId '${externalId}' is already mapped to another user`);
    }
  }

  private async releaseExternalId(tenantId: string, externalId: string, userId: string): Promise<void> {
    await this.externalIds.release({ tenantId, externalId, userId });
  }

  private async syncAccount(
    actor: Actor,
    write: {
      readonly userId: string;
      readonly externalId?: string;
      readonly email?: string;
      readonly roles?: readonly string[];
      readonly active?: boolean;
    },
    tenantId?: string,
    metadata?: DocumentData,
    transaction?: {
      readonly store: ScimAtomicStore;
      readonly operations: readonly ScimAtomicOperation[];
    }
  ) {
    return this.users.syncProvider({
      actor,
      provider: SCIM_PROVIDER,
      subject: externalIdForSync(write.userId, write.externalId),
      userId: write.userId,
      replaceProviderSubject: true,
      ...(write.email === undefined || write.email === null ? {} : { email: write.email }),
      ...(write.roles === undefined ? {} : { roles: write.roles }),
      ...(write.active === undefined ? {} : { enabled: write.active }),
      ...(tenantId === undefined ? {} : { tenantId }),
      ...(metadata === undefined ? {} : { metadata })
    }, transaction);
  }

  private async changeAccountEnabled(
    actor: Actor,
    account: UserAccount,
    wasEnabled: boolean,
    enabled: boolean,
    tenantId?: string,
    metadata?: DocumentData
  ): Promise<UserAccount> {
    if (wasEnabled === enabled) {
      return account;
    }
    const command = {
      actor,
      userId: account.userId,
      ...(tenantId === undefined ? {} : { tenantId }),
      expectedVersion: account.version,
      ...(metadata === undefined ? {} : { metadata })
    };
    return enabled ? this.users.enable(command) : this.users.disable(command);
  }

  private async clearAccountEmail(
    actor: Actor,
    account: UserAccount,
    email: string | null | undefined,
    tenantId?: string,
    metadata?: DocumentData
  ): Promise<UserAccount> {
    if (email !== null || account.email === undefined) {
      return account;
    }
    return this.users.clearEmail({
      actor,
      userId: account.userId,
      ...(tenantId === undefined ? {} : { tenantId }),
      expectedVersion: account.version,
      ...(metadata === undefined ? {} : { metadata })
    });
  }
}

function scimGroupId(displayName: string): string {
  return `group:${displayName}`;
}

function externalIdForWrite(
  write: ScimUserWrite,
  existingExternalId?: string | undefined
): string | undefined {
  if (write.externalId?.startsWith(SCIM_PROVIDER_SUBJECT_PREFIX)) {
    throw badRequest("SCIM externalId cannot use the reserved provider subject prefix");
  }
  return write.externalId ?? existingExternalId;
}

function externalIdForSync(userId: string, externalId: string | undefined): string {
  return externalId ?? `scim:${userId}`;
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "status" in error && (error as { status?: unknown }).status === 404;
}

function validationIssues(error: unknown, roles: readonly string[]): readonly ValidationIssue[] {
  if (typeof error === "object" && error !== null && "issues" in error && Array.isArray((error as { issues?: unknown }).issues)) {
    return (error as { issues: readonly ValidationIssue[] }).issues;
  }
  return roles.map((role) => ({ field: "roles", code: "role_not_found", message: `Role '${role}' is not in the role catalog` }));
}
