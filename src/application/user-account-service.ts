import { domainEventPayloadKind } from "../core/domain-events.js";
import { notFound } from "../core/errors.js";
import { userAccountsStream } from "../core/streams.js";
import {
  DEFAULT_TENANT_ID,
  SYSTEM_MANAGER_ROLE,
  type Actor,
  type DocumentData,
  type DomainEvent,
  type TenantId
} from "../core/types.js";
import {
  userAccountCreatedPayload,
  userAccountStatusChangedPayload,
  findUserAuthProviderLink,
  userAccountEvent,
  userAuthProviderChangePayload,
  userAuthProviderSubjectReplacedPayload,
  userAuthProviderCreatedPayloads,
  userAuthProviderPayloadInput,
  userEmailVerificationDeliveryFailedPayload,
  userEmailVerificationRequestedPayload,
  userEmailVerifiedPayload,
  userEmailClearedPayload,
  userPasswordChangedPayload,
  userPasswordRehashedPayload,
  userPasswordResetDeliveryFailedPayload,
  userPasswordResetCompletedPayload,
  userPasswordResetRequestedPayload,
  providerSyncChangesState,
  replayUserAccountAppend,
  USER_ACCOUNT_PAYLOAD_KINDS,
  userRolesChangedPayload,
  type UserAccountEventPayload
} from "./user-account-events.js";
import {
  foldUserAccount,
  foldUserAccountFrom,
  isUserAccountStatePayloadKind,
  publicUserAccount,
  userAccountActor,
  type UserAccount,
  type UserAccountEmailVerificationChallenge,
  type UserAccountRecoveryChallenge,
  type UserAccountState
} from "../core/user-accounts.js";
import type { AccountRecoveryNotifier } from "../ports/account-recovery.js";
import type { AuditEventStore } from "../ports/audit-event-store.js";
import { systemClock, type Clock } from "../ports/clock.js";
import type { EventStore } from "../ports/event-store.js";
import type { EventAppendBatchEntry, EventBatchStore } from "../ports/event-store.js";
import type { ScimAtomicOperation, ScimAtomicStore } from "../ports/scim-atomic-store.js";
import { cryptoIdGenerator, type IdGenerator } from "../ports/id-generator.js";
import type { PasswordHasher } from "../ports/password-hasher.js";
import {
  emailVerificationPatch,
  ensureUserAccountAdmin,
  ensureUserAccountCreatable,
  ensureUserAccountExists,
  ensureUserAccountExpectedVersion,
  ensureUserAccountSessionCurrent,
  ensureUserRecoveryChallengeUsable,
  normalizeRecoveryExpirySeconds,
  normalizeOptionalUserEmail,
  normalizeRequiredUserAccountText,
  normalizeRequiredUserRoles,
  normalizeUserLoginPassword,
  normalizeUserPassword,
  normalizeUserRecoveryToken,
  invalidUserRecoveryToken,
  providerSyncCreatedEnabled,
  providerSyncCreatedRoles,
  recoveryExpiresAtFrom,
  resolveProviderSyncUserId,
  resolveUserAccountActorTenant,
  resolveUserAccountSessionTenant,
  ensureUserAccountPasswordLoginAllowed,
  userAccountAppendConflict,
  userAccountPasswordHashForLogin,
  userAccountEmailVerificationDeliveryEmail,
  userAccountEmailVerificationChallengeForCompletion,
  ensureUserAccountPasswordResettable,
  userAccountPasswordResetDeliveryEmail,
  userAccountSavedEventVersion,
  planUserAccountEnabledChange,
  planUserAccountRoleChange
} from "./user-account-policy.js";
import type { UserRoleValidator } from "./user-role-validator.js";

export type { UserAccountEventPayload } from "./user-account-events.js";

const DEFAULT_PASSWORD_RESET_EXPIRY_SECONDS = 3_600;
const DEFAULT_EMAIL_VERIFICATION_EXPIRY_SECONDS = 86_400;
const RECOVERY_ACTOR_ID = "anonymous";

export interface UserAccountServiceOptions {
  readonly events: EventStore;
  readonly passwords: PasswordHasher;
  readonly tokenSecrets?: PasswordHasher;
  readonly recovery?: AccountRecoveryNotifier;
  readonly ids?: IdGenerator;
  readonly recoveryTokens?: IdGenerator;
  readonly passwordResetExpiresInSeconds?: number;
  readonly emailVerificationExpiresInSeconds?: number;
  readonly clock?: Clock;
  readonly adminRoles?: readonly string[];
  readonly roleValidator?: UserRoleValidator;
}

export interface CreateUserAccountCommand {
  readonly actor: Actor;
  readonly userId: string;
  readonly email?: string;
  readonly password: string;
  readonly roles: readonly string[];
  readonly enabled?: boolean;
  readonly tenantId?: TenantId;
  readonly expectedVersion?: number;
  readonly metadata?: DocumentData;
}

export interface ChangeUserPasswordCommand {
  readonly actor: Actor;
  readonly userId: string;
  readonly password: string;
  readonly tenantId?: TenantId;
  readonly expectedVersion?: number;
  readonly metadata?: DocumentData;
}

export interface ChangeUserRolesCommand {
  readonly actor: Actor;
  readonly userId: string;
  readonly roles: readonly string[];
  readonly tenantId?: TenantId;
  readonly expectedVersion?: number;
  readonly metadata?: DocumentData;
}

export interface ApplyUserAccountRoleChange {
  readonly userId: string;
  readonly roles: readonly string[];
  readonly expectedVersion?: number;
}

export interface SetUserAccountEnabledCommand {
  readonly actor: Actor;
  readonly userId: string;
  readonly tenantId?: TenantId;
  readonly expectedVersion?: number;
  readonly metadata?: DocumentData;
}

export interface SyncAuthProviderAccountCommand {
  readonly actor: Actor;
  readonly provider: string;
  readonly subject: string;
  readonly userId?: string;
  readonly email?: string | null;
  readonly roles?: readonly string[];
  readonly enabled?: boolean;
  readonly emailVerified?: boolean;
  readonly tenantId?: TenantId;
  readonly expectedVersion?: number;
  readonly metadata?: DocumentData;
  readonly replaceProviderSubject?: boolean;
}

export interface AuthenticateUserAccountCommand {
  readonly userId: string;
  readonly password: string;
  readonly tenantId?: TenantId;
}

export interface RequestUserPasswordResetCommand {
  readonly userId: string;
  readonly tenantId?: TenantId;
  readonly metadata?: DocumentData;
}

export interface ResetUserPasswordCommand {
  readonly userId: string;
  readonly token: string;
  readonly password: string;
  readonly tenantId?: TenantId;
  readonly metadata?: DocumentData;
}

export interface RequestUserEmailVerificationCommand {
  readonly userId: string;
  readonly tenantId?: TenantId;
  readonly metadata?: DocumentData;
}

export interface VerifyUserEmailCommand {
  readonly userId: string;
  readonly token: string;
  readonly tenantId?: TenantId;
  readonly metadata?: DocumentData;
}

export interface AccountRecoveryRequestResult {
  readonly tenantId: TenantId;
  readonly userId: string;
  readonly delivered: boolean;
}

export interface AuthenticatedUserAccount {
  readonly actor: Actor;
  readonly account: UserAccount;
}

export interface UserAccountList {
  readonly tenantId: TenantId;
  readonly accounts: readonly UserAccount[];
}

export class UserAccountService {
  private readonly events: EventStore & Partial<AuditEventStore>;
  private readonly passwords: PasswordHasher;
  private readonly tokenSecrets: PasswordHasher;
  private readonly recovery: AccountRecoveryNotifier | undefined;
  private readonly ids: IdGenerator;
  private readonly recoveryTokens: IdGenerator;
  private readonly passwordResetExpiresInSeconds: number;
  private readonly emailVerificationExpiresInSeconds: number;
  private readonly clock: Clock;
  private readonly adminRoles: readonly string[];
  private readonly roleValidator: UserRoleValidator | undefined;

  constructor(options: UserAccountServiceOptions) {
    this.events = options.events;
    this.passwords = options.passwords;
    this.tokenSecrets = options.tokenSecrets ?? options.passwords;
    this.recovery = options.recovery;
    this.ids = options.ids ?? cryptoIdGenerator;
    this.recoveryTokens = options.recoveryTokens ?? cryptoIdGenerator;
    this.passwordResetExpiresInSeconds = normalizeRecoveryExpirySeconds(
      options.passwordResetExpiresInSeconds,
      DEFAULT_PASSWORD_RESET_EXPIRY_SECONDS
    );
    this.emailVerificationExpiresInSeconds = normalizeRecoveryExpirySeconds(
      options.emailVerificationExpiresInSeconds,
      DEFAULT_EMAIL_VERIFICATION_EXPIRY_SECONDS
    );
    this.clock = options.clock ?? systemClock;
    this.adminRoles = options.adminRoles ?? [SYSTEM_MANAGER_ROLE];
    this.roleValidator = options.roleValidator;
  }

  async create(command: CreateUserAccountCommand): Promise<UserAccount> {
    ensureUserAccountAdmin(command.actor, this.adminRoles);
    const tenantId = resolveUserAccountActorTenant(command.actor, command.tenantId);
    const userId = normalizeRequiredUserAccountText(command.userId, "User id");
    const roles = normalizeRequiredUserRoles(command.roles);
    const password = normalizeUserPassword(command.password);
    const email = normalizeOptionalUserEmail(command.email);
    const state = await this.stateFor(tenantId, userId);
    ensureUserAccountExpectedVersion(state, command.expectedVersion);
    ensureUserAccountCreatable(state);
    await this.validateRoles(tenantId, roles);
    const passwordHash = await this.passwords.hash(password);
    const saved = await this.appendEvent({
      tenantId,
      stream: userAccountsStream(tenantId, userId),
      expectedVersion: state.version,
      actorId: command.actor.id,
      metadata: command.metadata,
      payload: userAccountCreatedPayload({
        userId,
        ...(email === undefined ? {} : { email }),
        roles,
        passwordHash,
        enabled: command.enabled ?? true
      })
    });
    return publicUserAccount(foldUserAccount(tenantId, userId, saved));
  }

  async get(actor: Actor, userId: string, tenantId?: TenantId): Promise<UserAccount> {
    ensureUserAccountAdmin(actor, this.adminRoles);
    const resolvedTenantId = resolveUserAccountActorTenant(actor, tenantId);
    const state = await this.existingStateFor(resolvedTenantId, normalizeRequiredUserAccountText(userId, "User id"));
    return publicUserAccount(state);
  }

  async list(actor: Actor, tenantId?: TenantId): Promise<UserAccountList> {
    ensureUserAccountAdmin(actor, this.adminRoles);
    const resolvedTenantId = resolveUserAccountActorTenant(actor, tenantId);
    const searchEvents = this.events.searchEvents;
    if (searchEvents === undefined) {
      throw notFound("User account catalog is not available");
    }
    const events = await searchEvents.call(this.events, {
      tenantId: resolvedTenantId,
      doctype: "__UserAccounts",
      payloadKinds: USER_ACCOUNT_PAYLOAD_KINDS
    });
    const eventsByUser = new Map<string, DomainEvent<UserAccountEventPayload>[]>();
    for (const event of events) {
      if (!isUserAccountStatePayloadKind(domainEventPayloadKind(event))) {
        continue;
      }
      const accountEvent = event as DomainEvent<UserAccountEventPayload>;
      const userEvents = eventsByUser.get(accountEvent.payload.userId) ?? [];
      userEvents.push(accountEvent);
      eventsByUser.set(accountEvent.payload.userId, userEvents);
    }
    const accounts = [...eventsByUser.entries()]
      .map(([userId, userEvents]) => foldUserAccount(resolvedTenantId, userId, userEvents))
      .filter((state) => state.exists)
      .map(publicUserAccount)
      .sort((left, right) => left.userId.localeCompare(right.userId));
    return Object.freeze({
      tenantId: resolvedTenantId,
      accounts: Object.freeze(accounts)
    });
  }

  authorizeAdministration(actor: Actor, tenantId?: TenantId): void {
    ensureUserAccountAdmin(actor, this.adminRoles);
    resolveUserAccountActorTenant(actor, tenantId);
  }

  async changePassword(command: ChangeUserPasswordCommand): Promise<UserAccount> {
    ensureUserAccountAdmin(command.actor, this.adminRoles);
    const tenantId = resolveUserAccountActorTenant(command.actor, command.tenantId);
    const userId = normalizeRequiredUserAccountText(command.userId, "User id");
    const password = normalizeUserPassword(command.password);
    const state = await this.existingStateFor(tenantId, userId);
    ensureUserAccountExpectedVersion(state, command.expectedVersion);
    const passwordHash = await this.passwords.hash(password);
    const saved = await this.appendEvent({
      tenantId,
      stream: userAccountsStream(tenantId, userId),
      expectedVersion: state.version,
      actorId: command.actor.id,
      metadata: command.metadata,
      payload: userPasswordChangedPayload({
        userId,
        passwordHash
      })
    });
    return this.refold(tenantId, userId, state.version, saved);
  }

  async changeRoles(command: ChangeUserRolesCommand): Promise<UserAccount> {
    ensureUserAccountAdmin(command.actor, this.adminRoles);
    const tenantId = resolveUserAccountActorTenant(command.actor, command.tenantId);
    const userId = normalizeRequiredUserAccountText(command.userId, "User id");
    const roles = normalizeRequiredUserRoles(command.roles);
    const state = await this.existingStateFor(tenantId, userId);
    ensureUserAccountExpectedVersion(state, command.expectedVersion);
    await this.validateRoles(tenantId, roles);
    if (planUserAccountRoleChange(state, roles).status === "noop") {
      return publicUserAccount(state);
    }
    const saved = await this.appendEvent({
      tenantId,
      stream: userAccountsStream(tenantId, userId),
      expectedVersion: state.version,
      actorId: command.actor.id,
      metadata: command.metadata,
      payload: userRolesChangedPayload({
        userId,
        roles
      })
    });
    return this.refold(tenantId, userId, state.version, saved);
  }

  async applyRoleChanges(command: {
    readonly actor: Actor;
    readonly changes: readonly ApplyUserAccountRoleChange[];
    readonly tenantId?: TenantId;
    readonly metadata?: DocumentData;
  }): Promise<readonly UserAccount[]> {
    ensureUserAccountAdmin(command.actor, this.adminRoles);
    const tenantId = resolveUserAccountActorTenant(command.actor, command.tenantId);
    const prepared = await this.prepareRoleChanges(command);
    const entries = prepared.entries;
    if (entries.length === 0) {
      return [];
    }
    const batchEvents = this.events as EventStore & Partial<EventBatchStore>;
    if (typeof batchEvents.appendBatch !== "function") {
      throw notFound("Atomic user role changes are unavailable");
    }
    const saved = await batchEvents.appendBatch(entries);
    return await Promise.all(
      entries.map(async (entry) => {
        const userId = (entry.events[0]?.payload as { readonly userId?: string }).userId;
        if (userId === undefined) {
          throw notFound("Batched role change is missing a user id");
        }
        return publicUserAccount(
          replayUserAccountAppend(
            tenantId,
            userId,
            await this.events.readStream(userAccountsStream(tenantId, userId), { maxSequence: entry.expectedVersion }),
            saved.filter((event) => event.stream === entry.stream)
          )
        );
      })
    );
  }

  async prepareRoleChanges(command: {
    readonly actor: Actor;
    readonly changes: readonly ApplyUserAccountRoleChange[];
    readonly tenantId?: TenantId;
    readonly metadata?: DocumentData;
  }): Promise<{
    readonly tenantId: TenantId;
    readonly entries: readonly EventAppendBatchEntry[];
  }> {
    ensureUserAccountAdmin(command.actor, this.adminRoles);
    const tenantId = resolveUserAccountActorTenant(command.actor, command.tenantId);
    const entries: EventAppendBatchEntry[] = [];
    for (const change of command.changes) {
      const userId = normalizeRequiredUserAccountText(change.userId, "User id");
      const roles = normalizeRequiredUserRoles(change.roles);
      const state = await this.stateFor(tenantId, userId);
      ensureUserAccountExpectedVersion(state, change.expectedVersion);
      await this.validateRoles(tenantId, roles);
      if (planUserAccountRoleChange(state, roles).status === "noop") {
        continue;
      }
      const stream = userAccountsStream(tenantId, userId);
      entries.push({
        stream,
        expectedVersion: state.version,
        events: [
          userAccountEvent({
            id: this.ids.next("evt_"),
            tenantId,
            stream,
            actorId: command.actor.id,
            occurredAt: this.clock.now(),
            payload: userRolesChangedPayload({ userId, roles }),
            ...(command.metadata === undefined ? {} : { metadata: command.metadata })
          })
        ]
      });
    }
    return { tenantId, entries };
  }

  async enable(command: SetUserAccountEnabledCommand): Promise<UserAccount> {
    return this.changeEnabled(command, true);
  }

  async disable(command: SetUserAccountEnabledCommand): Promise<UserAccount> {
    return this.changeEnabled(command, false);
  }

  async syncProvider(
    command: SyncAuthProviderAccountCommand,
    transaction?: {
      readonly store: ScimAtomicStore;
      readonly operations: readonly ScimAtomicOperation[];
    }
  ): Promise<UserAccount> {
    ensureUserAccountAdmin(command.actor, this.adminRoles);
    const tenantId = resolveUserAccountActorTenant(command.actor, command.tenantId);
    const provider = normalizeRequiredUserAccountText(command.provider, "Provider");
    const subject = normalizeRequiredUserAccountText(command.subject, "Provider subject");
    const email = normalizeOptionalUserEmail(command.email);
    const userId = resolveProviderSyncUserId(provider, subject, email, command.userId);
    const roles = command.roles === undefined ? undefined : normalizeRequiredUserRoles(command.roles);
    const state = await this.stateFor(tenantId, userId);
    ensureUserAccountExpectedVersion(state, command.expectedVersion);
    const verifiedPatch = emailVerificationPatch(
      command.emailVerified,
      email ?? state.email,
      state.email,
      state.emailVerifiedAt,
      this.clock.now()
    );

    if (!state.exists) {
      const createdRoles = providerSyncCreatedRoles(roles);
      const enabled = providerSyncCreatedEnabled(command.enabled);
      await this.validateRoles(tenantId, createdRoles);
      const [createdPayload, linkedPayload] = userAuthProviderCreatedPayloads({
        userId,
        provider,
        subject,
        ...(email === undefined ? {} : { email }),
        roles: createdRoles,
        enabled,
        ...(verifiedPatch === undefined ? {} : { emailVerifiedAt: verifiedPatch })
      });
      const saved = await this.appendEvents({
        tenantId,
        stream: userAccountsStream(tenantId, userId),
        expectedVersion: state.version,
        actorId: command.actor.id,
        metadata: command.metadata,
        events: [
          { payload: createdPayload },
          { payload: linkedPayload }
        ]
      });
      return publicUserAccount(foldUserAccount(tenantId, userId, saved));
    }

    if (roles !== undefined) {
      await this.validateRoles(tenantId, roles);
    }
    const link = findUserAuthProviderLink(state.providers, provider, subject);
    const providerPayload = userAuthProviderPayloadInput({
      userId,
      provider,
      subject,
      ...(email === undefined ? {} : { email }),
      ...(roles === undefined ? {} : { roles }),
      ...(command.enabled === undefined ? {} : { enabled: command.enabled }),
      ...(verifiedPatch === undefined ? {} : { emailVerifiedAt: verifiedPatch })
    });
    const payload = userAuthProviderChangePayload(providerPayload, link);
    const providerLink = state.providers.find((candidate) => candidate.provider === provider);
    if (
      command.replaceProviderSubject === true &&
      providerLink !== undefined &&
      providerLink.subject !== subject
    ) {
      const saved = await this.appendEvents({
        tenantId,
        stream: userAccountsStream(tenantId, userId),
        expectedVersion: state.version,
        actorId: command.actor.id,
        metadata: command.metadata,
        events: [
          {
            payload: userAuthProviderSubjectReplacedPayload({
              ...providerPayload,
              previousSubject: providerLink.subject
            })
          }
        ]
      });
      return this.refold(tenantId, userId, state.version, saved);
    }
    if (link !== undefined && !providerSyncChangesState(state, link, payload)) {
      return publicUserAccount(state);
    }
    const saved = await this.appendEvents({
      tenantId,
      stream: userAccountsStream(tenantId, userId),
      expectedVersion: state.version,
      actorId: command.actor.id,
      metadata: command.metadata,
      events: [
        {
          payload
        }
      ]
    });
    return this.refold(tenantId, userId, state.version, saved);
  }

  async authenticate(command: AuthenticateUserAccountCommand): Promise<Actor> {
    return (await this.authenticateAccount(command)).actor;
  }

  async authenticateAccount(command: AuthenticateUserAccountCommand): Promise<AuthenticatedUserAccount> {
    const tenantId = command.tenantId ?? DEFAULT_TENANT_ID;
    const userId = normalizeRequiredUserAccountText(command.userId, "User id");
    const password = normalizeUserLoginPassword(command.password);
    const state = await this.stateFor(tenantId, userId);
    const passwordHash = userAccountPasswordHashForLogin(state);
    const verified = await this.passwords.verify(password, passwordHash);
    ensureUserAccountPasswordLoginAllowed(state, verified);
    const upgraded = await this.rehashPasswordIfStale({ tenantId, userId, password, passwordHash, state });
    return { actor: userAccountActor(upgraded), account: publicUserAccount(upgraded) };
  }

  /**
   * Upgrades a stored password hash to the current hashing parameters after a
   * successful login, so raising the cost factor reaches existing accounts
   * instead of only new ones.
   *
   * Returns the state the caller must build its session from. That matters: the
   * rehash appends an event, which advances `state.version`, and
   * `ensureUserAccountSessionCurrent` compares a session's recorded version
   * against the current one. Returning the pre-rehash state would hand out a
   * session that is invalid on its very next request.
   *
   * A failed upgrade never fails the login. The old hash still verifies, so the
   * worst case is that this account tries again next time.
   */
  private async rehashPasswordIfStale(input: {
    readonly tenantId: TenantId;
    readonly userId: string;
    readonly password: string;
    readonly passwordHash: string;
    readonly state: UserAccountState;
  }): Promise<UserAccountState> {
    if (this.passwords.needsRehash?.(input.passwordHash) !== true) {
      return input.state;
    }
    try {
      const passwordHash = await this.passwords.hash(input.password);
      const saved = await this.appendEvent({
        tenantId: input.tenantId,
        stream: userAccountsStream(input.tenantId, input.userId),
        expectedVersion: input.state.version,
        actorId: input.userId,
        metadata: undefined,
        payload: userPasswordRehashedPayload({
          userId: input.userId,
          passwordHash
        })
      });
      return foldUserAccountFrom(input.state, input.tenantId, input.userId, saved);
    } catch {
      // Concurrent writes, storage failures, anything: the login already
      // succeeded on the existing hash and must not be turned into an error.
      return input.state;
    }
  }

  async requestPasswordReset(command: RequestUserPasswordResetCommand): Promise<AccountRecoveryRequestResult> {
    const tenantId = command.tenantId ?? DEFAULT_TENANT_ID;
    const userId = normalizeRequiredUserAccountText(command.userId, "User id");
    const state = await this.stateFor(tenantId, userId);
    const recovery = this.recovery;
    const email = userAccountPasswordResetDeliveryEmail(state, recovery !== undefined);
    if (email === undefined || recovery === undefined) {
      return { tenantId, userId, delivered: false };
    }
    const token = this.recoveryTokens.next("tok_");
    const expiresAt = recoveryExpiresAtFrom(this.clock.now(), this.passwordResetExpiresInSeconds);
    const tokenHash = await this.tokenSecrets.hash(token);
    let saved: readonly DomainEvent[];
    try {
      saved = await this.appendEvent({
        tenantId,
        stream: userAccountsStream(tenantId, userId),
        expectedVersion: state.version,
        actorId: RECOVERY_ACTOR_ID,
        metadata: command.metadata,
        payload: userPasswordResetRequestedPayload({
          userId,
          tokenHash,
          expiresAt
        })
      });
    } catch (error) {
      if (userAccountAppendConflict(error)) {
        return { tenantId, userId, delivered: false };
      }
      throw error;
    }
    try {
      await recovery.sendPasswordReset({ tenantId, userId, email, token, expiresAt });
    } catch {
      await this.markRecoveryDeliveryFailed({
        tenantId,
        userId,
        expectedVersion: userAccountSavedEventVersion(saved, state.version),
        metadata: command.metadata,
        payload: userPasswordResetDeliveryFailedPayload({
          userId
        })
      });
      return { tenantId, userId, delivered: false };
    }
    return { tenantId, userId, delivered: true };
  }

  async resetPassword(command: ResetUserPasswordCommand): Promise<UserAccount> {
    const tenantId = command.tenantId ?? DEFAULT_TENANT_ID;
    const userId = normalizeRequiredUserAccountText(command.userId, "User id");
    const token = normalizeUserRecoveryToken(command.token);
    const password = normalizeUserPassword(command.password);
    const state = await this.stateFor(tenantId, userId);
    ensureUserAccountPasswordResettable(state);
    await this.ensureValidRecoveryChallenge(state, state.passwordReset, token);
    const passwordHash = await this.passwords.hash(password);
    const saved = await this.appendEvent({
      tenantId,
      stream: userAccountsStream(tenantId, userId),
      expectedVersion: state.version,
      actorId: RECOVERY_ACTOR_ID,
      metadata: command.metadata,
      payload: userPasswordResetCompletedPayload({
        userId,
        passwordHash
      })
    });
    return this.refold(tenantId, userId, state.version, saved);
  }

  async requestEmailVerification(command: RequestUserEmailVerificationCommand): Promise<AccountRecoveryRequestResult> {
    const tenantId = command.tenantId ?? DEFAULT_TENANT_ID;
    const userId = normalizeRequiredUserAccountText(command.userId, "User id");
    const state = await this.stateFor(tenantId, userId);
    const recovery = this.recovery;
    const email = userAccountEmailVerificationDeliveryEmail(state, recovery !== undefined);
    if (email === undefined || recovery === undefined) {
      return { tenantId, userId, delivered: false };
    }
    const token = this.recoveryTokens.next("tok_");
    const expiresAt = recoveryExpiresAtFrom(this.clock.now(), this.emailVerificationExpiresInSeconds);
    const tokenHash = await this.tokenSecrets.hash(token);
    let saved: readonly DomainEvent[];
    try {
      saved = await this.appendEvent({
        tenantId,
        stream: userAccountsStream(tenantId, userId),
        expectedVersion: state.version,
        actorId: RECOVERY_ACTOR_ID,
        metadata: command.metadata,
        payload: userEmailVerificationRequestedPayload({
          userId,
          email,
          tokenHash,
          expiresAt
        })
      });
    } catch (error) {
      if (userAccountAppendConflict(error)) {
        return { tenantId, userId, delivered: false };
      }
      throw error;
    }
    try {
      await recovery.sendEmailVerification({ tenantId, userId, email, token, expiresAt });
    } catch {
      await this.markRecoveryDeliveryFailed({
        tenantId,
        userId,
        expectedVersion: userAccountSavedEventVersion(saved, state.version),
        metadata: command.metadata,
        payload: userEmailVerificationDeliveryFailedPayload({
          userId,
          email
        })
      });
      return { tenantId, userId, delivered: false };
    }
    return { tenantId, userId, delivered: true };
  }

  async verifyEmail(command: VerifyUserEmailCommand): Promise<UserAccount> {
    const tenantId = command.tenantId ?? DEFAULT_TENANT_ID;
    const userId = normalizeRequiredUserAccountText(command.userId, "User id");
    const token = normalizeUserRecoveryToken(command.token);
    const state = await this.stateFor(tenantId, userId);
    const challenge = userAccountEmailVerificationChallengeForCompletion(state);
    await this.ensureValidRecoveryChallenge(state, challenge, token);
    const saved = await this.appendEvent({
      tenantId,
      stream: userAccountsStream(tenantId, userId),
      expectedVersion: state.version,
      actorId: RECOVERY_ACTOR_ID,
      metadata: command.metadata,
      payload: userEmailVerifiedPayload({
        userId,
        email: challenge.email
      })
    });
    return this.refold(tenantId, userId, state.version, saved);
  }

  async clearEmail(command: {
    readonly actor: Actor;
    readonly userId: string;
    readonly tenantId?: TenantId;
    readonly expectedVersion?: number;
    readonly metadata?: DocumentData;
  }): Promise<UserAccount> {
    ensureUserAccountAdmin(command.actor, this.adminRoles);
    const tenantId = resolveUserAccountActorTenant(command.actor, command.tenantId);
    const userId = normalizeRequiredUserAccountText(command.userId, "User id");
    const state = await this.existingStateFor(tenantId, userId);
    ensureUserAccountExpectedVersion(state, command.expectedVersion);
    if (state.email === undefined) {
      return publicUserAccount(state);
    }
    const saved = await this.appendEvent({
      tenantId,
      stream: userAccountsStream(tenantId, userId),
      expectedVersion: state.version,
      actorId: command.actor.id,
      metadata: command.metadata,
      payload: userEmailClearedPayload({ userId })
    });
    return this.refold(tenantId, userId, state.version, saved);
  }

  async resolveSessionActor(actor: Actor, accountVersion: number | undefined): Promise<Actor> {
    const tenantId = resolveUserAccountSessionTenant(actor);
    const state = await this.stateFor(tenantId, normalizeRequiredUserAccountText(actor.id, "User id"));
    ensureUserAccountSessionCurrent(state, accountVersion);
    return userAccountActor(state);
  }

  private async changeEnabled(command: SetUserAccountEnabledCommand, enabled: boolean): Promise<UserAccount> {
    ensureUserAccountAdmin(command.actor, this.adminRoles);
    const tenantId = resolveUserAccountActorTenant(command.actor, command.tenantId);
    const userId = normalizeRequiredUserAccountText(command.userId, "User id");
    const state = await this.existingStateFor(tenantId, userId);
    ensureUserAccountExpectedVersion(state, command.expectedVersion);
    if (planUserAccountEnabledChange(state, enabled).status === "noop") {
      return publicUserAccount(state);
    }
    const saved = await this.appendEvent({
      tenantId,
      stream: userAccountsStream(tenantId, userId),
      expectedVersion: state.version,
      actorId: command.actor.id,
      metadata: command.metadata,
      payload: userAccountStatusChangedPayload({ userId, enabled })
    });
    return this.refold(tenantId, userId, state.version, saved);
  }

  private async refold(
    tenantId: TenantId,
    userId: string,
    previousVersion: number,
    saved: readonly DomainEvent[]
  ): Promise<UserAccount> {
    return publicUserAccount(
      replayUserAccountAppend(
        tenantId,
        userId,
        await this.events.readStream(userAccountsStream(tenantId, userId), { maxSequence: previousVersion }),
        saved
      )
    );
  }

  private async appendEvent<TPayload extends UserAccountEventPayload>(options: {
    readonly tenantId: TenantId;
    readonly stream: string;
    readonly expectedVersion: number;
    readonly actorId: string;
    readonly metadata: DocumentData | undefined;
    readonly payload: TPayload;
  }) {
    return this.appendEvents({
      tenantId: options.tenantId,
      stream: options.stream,
      expectedVersion: options.expectedVersion,
      actorId: options.actorId,
      metadata: options.metadata,
      events: [{ payload: options.payload }]
    });
  }

  private async appendEvents(options: {
    readonly tenantId: TenantId;
    readonly stream: string;
    readonly expectedVersion: number;
    readonly actorId: string;
    readonly metadata: DocumentData | undefined;
    readonly events: readonly {
      readonly payload: UserAccountEventPayload;
    }[];
  }, transaction?: {
    readonly store: ScimAtomicStore;
    readonly operations: readonly ScimAtomicOperation[];
  }) {
    const occurredAt = this.clock.now();
    const events = options.events.map((item) => userAccountEvent({
      id: this.ids.next("evt_"),
      tenantId: options.tenantId,
      stream: options.stream,
      actorId: options.actorId,
      occurredAt,
      payload: item.payload,
      ...(options.metadata === undefined ? {} : { metadata: options.metadata })
    }));
    if (transaction === undefined) {
      return this.events.append(options.stream, options.expectedVersion, events);
    }
    return transaction.store.commit({
      events: [
        {
          stream: options.stream,
          expectedVersion: options.expectedVersion,
          events
        }
      ],
      operations: transaction.operations
    });
  }

  private async markRecoveryDeliveryFailed<TPayload extends UserAccountEventPayload>(options: {
    readonly tenantId: TenantId;
    readonly userId: string;
    readonly expectedVersion: number;
    readonly metadata: DocumentData | undefined;
    readonly payload: TPayload;
  }): Promise<void> {
    try {
      await this.appendEvent({
        tenantId: options.tenantId,
        stream: userAccountsStream(options.tenantId, options.userId),
        expectedVersion: options.expectedVersion,
        actorId: RECOVERY_ACTOR_ID,
        metadata: options.metadata,
        payload: options.payload
      });
    } catch (error) {
      if (userAccountAppendConflict(error)) {
        return;
      }
      throw error;
    }
  }

  private async existingStateFor(tenantId: TenantId, userId: string): Promise<UserAccountState> {
    const state = await this.stateFor(tenantId, userId);
    ensureUserAccountExists(state);
    return state;
  }

  private async stateFor(tenantId: TenantId, userId: string): Promise<UserAccountState> {
    return foldUserAccount(tenantId, userId, await this.events.readStream(userAccountsStream(tenantId, userId)));
  }

  private async validateRoles(tenantId: TenantId, roles: readonly string[]): Promise<void> {
    await this.roleValidator?.validateRoles({ tenantId, roles });
  }

  private async ensureValidRecoveryChallenge(
    state: UserAccountState,
    challenge: UserAccountRecoveryChallenge | UserAccountEmailVerificationChallenge | undefined,
    token: string
  ): Promise<void> {
    ensureUserRecoveryChallengeUsable(state, challenge, this.clock.now());
    if (!(await this.tokenSecrets.verify(token, challenge.tokenHash))) {
      throw invalidUserRecoveryToken();
    }
  }
}
