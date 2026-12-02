import { domainEventPayloadKind } from "../core/domain-events.js";
import {
  USER_ACCOUNT_STATE_PAYLOAD_KINDS,
  foldUserAccount,
  isUserAccountStatePayloadKind,
  userAccountStateEventType,
  type UserAccountState,
  type UserAccountStateEventPayload,
  type UserAccountStatePayloadKind,
  type UserAuthProviderLink
} from "../core/user-accounts.js";
import type {
  DocumentData,
  DomainEvent,
  NewDomainEvent,
  StreamName,
  TenantId
} from "../core/types.js";

export type UserAccountEventPayload = UserAccountStateEventPayload;

export type UserAccountPayloadKind = UserAccountStatePayloadKind;

export const USER_ACCOUNT_PAYLOAD_KINDS = USER_ACCOUNT_STATE_PAYLOAD_KINDS;

export interface UserPasswordChangedPayloadInput {
  readonly userId: string;
  readonly passwordHash: string;
}

export interface UserAccountCreatedPayloadInput {
  readonly userId: string;
  readonly email?: string;
  readonly roles: readonly string[];
  readonly passwordHash?: string;
  readonly enabled: boolean;
  readonly emailVerifiedAt?: string;
}

export interface UserAuthProviderPayloadInput {
  readonly userId: string;
  readonly provider: string;
  readonly subject: string;
  readonly email?: string;
  readonly roles?: readonly string[];
  readonly enabled?: boolean;
  readonly emailVerifiedAt?: string | null;
}

export interface UserAuthProviderSubjectReplacedPayloadInput extends UserAuthProviderPayloadInput {
  readonly previousSubject: string;
}

export interface UserAuthProviderCreatedPayloadsInput extends UserAuthProviderPayloadInput {
  readonly roles: readonly string[];
  readonly enabled: boolean;
}

export interface UserRolesChangedPayloadInput {
  readonly userId: string;
  readonly roles: readonly string[];
}

export interface UserPasswordResetRequestedPayloadInput {
  readonly userId: string;
  readonly tokenHash: string;
  readonly expiresAt: string;
}

export interface UserEmailVerificationRequestedPayloadInput {
  readonly userId: string;
  readonly email: string;
  readonly tokenHash: string;
  readonly expiresAt: string;
}

export interface UserEmailPayloadInput {
  readonly userId: string;
  readonly email: string;
}

export interface UserEmailClearPayloadInput {
  readonly userId: string;
}

export interface UserAccountStatusPayloadInput {
  readonly userId: string;
}

export interface UserAccountStatusChangedPayloadInput extends UserAccountStatusPayloadInput {
  readonly enabled: boolean;
}

export function userPasswordChangedPayload(
  input: UserPasswordChangedPayloadInput
): Extract<UserAccountEventPayload, { readonly kind: "UserPasswordChanged" }> {
  return {
    kind: "UserPasswordChanged",
    userId: input.userId,
    passwordHash: input.passwordHash
  };
}

export function userPasswordRehashedPayload(
  input: UserPasswordChangedPayloadInput
): Extract<UserAccountEventPayload, { readonly kind: "UserPasswordRehashed" }> {
  return {
    kind: "UserPasswordRehashed",
    userId: input.userId,
    passwordHash: input.passwordHash
  };
}

export function userAccountCreatedPayload(
  input: UserAccountCreatedPayloadInput
): Extract<UserAccountEventPayload, { readonly kind: "UserAccountCreated" }> {
  return {
    kind: "UserAccountCreated",
    userId: input.userId,
    ...(input.email === undefined ? {} : { email: input.email }),
    roles: input.roles,
    ...(input.passwordHash === undefined ? {} : { passwordHash: input.passwordHash }),
    enabled: input.enabled,
    ...(input.emailVerifiedAt === undefined ? {} : { emailVerifiedAt: input.emailVerifiedAt })
  };
}

export function userAuthProviderLinkedPayload(
  input: UserAuthProviderPayloadInput
): Extract<UserAccountEventPayload, { readonly kind: "UserAuthProviderLinked" }> {
  return {
    kind: "UserAuthProviderLinked",
    userId: input.userId,
    provider: input.provider,
    subject: input.subject,
    ...(input.email === undefined ? {} : { email: input.email }),
    ...(input.roles === undefined ? {} : { roles: input.roles }),
    ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    ...(input.emailVerifiedAt === undefined ? {} : { emailVerifiedAt: input.emailVerifiedAt })
  };
}

export function userAuthProviderSyncedPayload(
  input: UserAuthProviderPayloadInput
): Extract<UserAccountEventPayload, { readonly kind: "UserAuthProviderSynced" }> {
  return {
    kind: "UserAuthProviderSynced",
    userId: input.userId,
    provider: input.provider,
    subject: input.subject,
    ...(input.email === undefined ? {} : { email: input.email }),
    ...(input.roles === undefined ? {} : { roles: input.roles }),
    ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    ...(input.emailVerifiedAt === undefined ? {} : { emailVerifiedAt: input.emailVerifiedAt })
  };
}

export function userAuthProviderSubjectReplacedPayload(
  input: UserAuthProviderSubjectReplacedPayloadInput
): Extract<UserAccountEventPayload, { readonly kind: "UserAuthProviderSubjectReplaced" }> {
  return {
    kind: "UserAuthProviderSubjectReplaced",
    userId: input.userId,
    provider: input.provider,
    previousSubject: input.previousSubject,
    subject: input.subject,
    ...(input.email === undefined ? {} : { email: input.email }),
    ...(input.roles === undefined ? {} : { roles: input.roles }),
    ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    ...(input.emailVerifiedAt === undefined ? {} : { emailVerifiedAt: input.emailVerifiedAt })
  };
}

export function userAuthProviderPayloadInput(input: UserAuthProviderPayloadInput): UserAuthProviderPayloadInput {
  return {
    userId: input.userId,
    provider: input.provider,
    subject: input.subject,
    ...(input.email === undefined ? {} : { email: input.email }),
    ...(input.roles === undefined ? {} : { roles: input.roles }),
    ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    ...(input.emailVerifiedAt === undefined ? {} : { emailVerifiedAt: input.emailVerifiedAt })
  };
}

export function userAuthProviderCreatedPayloads(
  input: UserAuthProviderCreatedPayloadsInput
): readonly [
  Extract<UserAccountEventPayload, { readonly kind: "UserAccountCreated" }>,
  Extract<UserAccountEventPayload, { readonly kind: "UserAuthProviderLinked" }>
] {
  return [
    userAccountCreatedPayload({
      userId: input.userId,
      ...(input.email === undefined ? {} : { email: input.email }),
      roles: input.roles,
      enabled: input.enabled,
      ...(typeof input.emailVerifiedAt === "string" ? { emailVerifiedAt: input.emailVerifiedAt } : {})
    }),
    userAuthProviderLinkedPayload(input)
  ];
}

export function userAuthProviderChangePayload(
  input: UserAuthProviderPayloadInput,
  existingLink: UserAuthProviderLink | undefined
): UserAuthProviderChangePayload {
  return existingLink === undefined ? userAuthProviderLinkedPayload(input) : userAuthProviderSyncedPayload(input);
}

export function userPasswordResetCompletedPayload(
  input: UserPasswordChangedPayloadInput
): Extract<UserAccountEventPayload, { readonly kind: "UserPasswordResetCompleted" }> {
  return {
    kind: "UserPasswordResetCompleted",
    userId: input.userId,
    passwordHash: input.passwordHash
  };
}

export function userPasswordResetRequestedPayload(
  input: UserPasswordResetRequestedPayloadInput
): Extract<UserAccountEventPayload, { readonly kind: "UserPasswordResetRequested" }> {
  return {
    kind: "UserPasswordResetRequested",
    userId: input.userId,
    tokenHash: input.tokenHash,
    expiresAt: input.expiresAt
  };
}

export function userPasswordResetDeliveryFailedPayload(
  input: UserAccountStatusPayloadInput
): Extract<UserAccountEventPayload, { readonly kind: "UserPasswordResetDeliveryFailed" }> {
  return {
    kind: "UserPasswordResetDeliveryFailed",
    userId: input.userId
  };
}

export function userEmailVerificationRequestedPayload(
  input: UserEmailVerificationRequestedPayloadInput
): Extract<UserAccountEventPayload, { readonly kind: "UserEmailVerificationRequested" }> {
  return {
    kind: "UserEmailVerificationRequested",
    userId: input.userId,
    email: input.email,
    tokenHash: input.tokenHash,
    expiresAt: input.expiresAt
  };
}

export function userEmailVerifiedPayload(
  input: UserEmailPayloadInput
): Extract<UserAccountEventPayload, { readonly kind: "UserEmailVerified" }> {
  return {
    kind: "UserEmailVerified",
    userId: input.userId,
    email: input.email
  };
}

export function userEmailClearedPayload(
  input: UserEmailClearPayloadInput
): Extract<UserAccountEventPayload, { readonly kind: "UserEmailCleared" }> {
  return {
    kind: "UserEmailCleared",
    userId: input.userId
  };
}

export function userEmailVerificationDeliveryFailedPayload(
  input: UserEmailPayloadInput
): Extract<UserAccountEventPayload, { readonly kind: "UserEmailVerificationDeliveryFailed" }> {
  return {
    kind: "UserEmailVerificationDeliveryFailed",
    userId: input.userId,
    email: input.email
  };
}

export function userRolesChangedPayload(
  input: UserRolesChangedPayloadInput
): Extract<UserAccountEventPayload, { readonly kind: "UserRolesChanged" }> {
  return {
    kind: "UserRolesChanged",
    userId: input.userId,
    roles: input.roles
  };
}

export function userAccountEnabledPayload(
  input: UserAccountStatusPayloadInput
): Extract<UserAccountEventPayload, { readonly kind: "UserAccountEnabled" }> {
  return {
    kind: "UserAccountEnabled",
    userId: input.userId
  };
}

export function userAccountDisabledPayload(
  input: UserAccountStatusPayloadInput
): Extract<UserAccountEventPayload, { readonly kind: "UserAccountDisabled" }> {
  return {
    kind: "UserAccountDisabled",
    userId: input.userId
  };
}

export function userAccountStatusChangedPayload(
  input: UserAccountStatusChangedPayloadInput
): Extract<UserAccountEventPayload, { readonly kind: "UserAccountEnabled" | "UserAccountDisabled" }> {
  return input.enabled ? userAccountEnabledPayload(input) : userAccountDisabledPayload(input);
}

export interface UserAccountEventOptions<TPayload extends UserAccountEventPayload> {
  readonly id: string;
  readonly tenantId: TenantId;
  readonly stream: StreamName;
  readonly actorId: string;
  readonly occurredAt: string;
  readonly payload: TPayload;
  readonly metadata?: DocumentData;
}

export function userAccountEvent<TPayload extends UserAccountEventPayload>(
  options: UserAccountEventOptions<TPayload>
): NewDomainEvent<TPayload> {
  return {
    id: options.id,
    tenantId: options.tenantId,
    stream: options.stream,
    type: userAccountEventType(options.payload),
    doctype: "__UserAccounts",
    documentName: userAccountDocumentName(options.payload),
    actorId: options.actorId,
    occurredAt: options.occurredAt,
    payload: options.payload,
    metadata: options.metadata ?? {}
  };
}

export function userAccountDocumentName(payload: UserAccountEventPayload): string {
  return payload.userId;
}

export function userAccountEventType(payload: UserAccountEventPayload): UserAccountPayloadKind {
  return userAccountStateEventType(payload);
}

export function isUserAccountPayloadKind(kind: string): kind is UserAccountPayloadKind {
  return isUserAccountStatePayloadKind(kind);
}

export function isUserAccountEvent(event: DomainEvent): event is DomainEvent<UserAccountEventPayload> {
  return isUserAccountPayloadKind(domainEventPayloadKind(event));
}

export function replayUserAccountAppend(
  tenantId: TenantId,
  userId: string,
  previousEvents: readonly DomainEvent[],
  savedEvents: readonly DomainEvent[]
): UserAccountState {
  return foldUserAccount(tenantId, userId, [...previousEvents, ...savedEvents]);
}

export type UserAuthProviderChangePayload = Extract<
  UserAccountEventPayload,
  { readonly kind: "UserAuthProviderSynced" | "UserAuthProviderLinked" }
>;

export function userAuthProviderSubjectReplacedPayloadFrom(
  input: UserAuthProviderPayloadInput,
  previousSubject: string
): Extract<UserAccountEventPayload, { readonly kind: "UserAuthProviderSubjectReplaced" }> {
  return userAuthProviderSubjectReplacedPayload({ ...input, previousSubject });
}

export function findUserAuthProviderLink(
  providers: readonly UserAuthProviderLink[],
  provider: string,
  subject: string
): UserAuthProviderLink | undefined {
  return providers.find((link) => link.provider === provider && link.subject === subject);
}

export function providerSyncChangesState(
  state: UserAccountState,
  link: UserAuthProviderLink,
  payload: UserAuthProviderChangePayload
): boolean {
  if (payload.email !== undefined && (state.email !== payload.email || link.email !== payload.email)) {
    return true;
  }
  if (payload.roles !== undefined && (!arrayEquals(state.roles, payload.roles) || !arrayEquals(link.roles ?? [], payload.roles))) {
    return true;
  }
  if (payload.enabled !== undefined && (state.enabled !== payload.enabled || link.enabled !== payload.enabled)) {
    return true;
  }
  if (Object.prototype.hasOwnProperty.call(payload, "emailVerifiedAt")) {
    const next = payload.emailVerifiedAt === null ? undefined : payload.emailVerifiedAt;
    return state.emailVerifiedAt !== next || link.emailVerifiedAt !== next;
  }
  return false;
}

function arrayEquals(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

declare module "../core/types.js" {
  interface DomainEventPayloadMap {
    readonly UserAccountCreated: Extract<
      UserAccountEventPayload,
      { readonly kind: "UserAccountCreated" }
    >;
    readonly UserAuthProviderLinked: Extract<
      UserAccountEventPayload,
      { readonly kind: "UserAuthProviderLinked" }
    >;
    readonly UserAuthProviderSynced: Extract<
      UserAccountEventPayload,
      { readonly kind: "UserAuthProviderSynced" }
    >;
    readonly UserAuthProviderSubjectReplaced: Extract<
      UserAccountEventPayload,
      { readonly kind: "UserAuthProviderSubjectReplaced" }
    >;
    readonly UserPasswordChanged: Extract<
      UserAccountEventPayload,
      { readonly kind: "UserPasswordChanged" }
    >;
    readonly UserPasswordRehashed: Extract<
      UserAccountEventPayload,
      { readonly kind: "UserPasswordRehashed" }
    >;
    readonly UserPasswordResetRequested: Extract<
      UserAccountEventPayload,
      { readonly kind: "UserPasswordResetRequested" }
    >;
    readonly UserPasswordResetCompleted: Extract<
      UserAccountEventPayload,
      { readonly kind: "UserPasswordResetCompleted" }
    >;
    readonly UserPasswordResetDeliveryFailed: Extract<
      UserAccountEventPayload,
      { readonly kind: "UserPasswordResetDeliveryFailed" }
    >;
    readonly UserEmailVerificationRequested: Extract<
      UserAccountEventPayload,
      { readonly kind: "UserEmailVerificationRequested" }
    >;
    readonly UserEmailVerified: Extract<
      UserAccountEventPayload,
      { readonly kind: "UserEmailVerified" }
    >;
    readonly UserEmailCleared: Extract<
      UserAccountEventPayload,
      { readonly kind: "UserEmailCleared" }
    >;
    readonly UserEmailVerificationDeliveryFailed: Extract<
      UserAccountEventPayload,
      { readonly kind: "UserEmailVerificationDeliveryFailed" }
    >;
    readonly UserRolesChanged: Extract<
      UserAccountEventPayload,
      { readonly kind: "UserRolesChanged" }
    >;
    readonly UserAccountEnabled: Extract<
      UserAccountEventPayload,
      { readonly kind: "UserAccountEnabled" }
    >;
    readonly UserAccountDisabled: Extract<
      UserAccountEventPayload,
      { readonly kind: "UserAccountDisabled" }
    >;
  }
}
