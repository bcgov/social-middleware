/**
 * Verified Business BCeID identity, produced from CSS claims by either
 * login mode (direct code exchange or Kong X-Userinfo).
 */
export interface AgencyIdentity {
  userGuid: string;
  businessGuid: string;
  businessName: string;
  /** BCeID User ID (login name). Not stable - audit/display only, never a key. */
  username: string;
  displayName: string;
  email: string;
}

export type AgencyLoginErrorCode =
  'state_mismatch' | 'login_cancelled' | 'invalid_identity' | 'auth_failed';

export class AgencyLoginError extends Error {
  constructor(
    public readonly code: AgencyLoginErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AgencyLoginError';
  }
}

// IDIM: 32 alphanumeric characters, case preserving, upper case by convention
const GUID_PATTERN = /^[A-Za-z0-9]{32}$/;
const BCEID_BUSINESS_SUFFIX = '@bceidbusiness';
const BCEID_BUSINESS_IDP = 'bceidbusiness';

const rawString = (c: Record<string, unknown>, key: string) =>
  typeof c[key] === 'string' ? c[key] : undefined;

const displayString = (c: Record<string, unknown>, key: string) =>
  rawString(c, key)?.trim() ?? '';

/**
 * Validate CSS claims and build the agency identity.
 * Throws AgencyLoginError('invalid_identity') when the claims are not a
 * usable Business BCeID identity. GUIDs are normalised to upper case.
 */
export function parseAgencyClaims(claims: unknown): AgencyIdentity {
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) {
    throw new AgencyLoginError('invalid_identity', 'Claims are not an object');
  }
  const c = claims as Record<string, unknown>;

  const preferredUsername = rawString(c, 'preferred_username');
  if (!preferredUsername?.toLowerCase().endsWith(BCEID_BUSINESS_SUFFIX)) {
    throw new AgencyLoginError(
      'invalid_identity',
      'Identity is not Business BCeID',
    );
  }
  const idp = rawString(c, 'identity_provider');
  if (idp !== undefined && idp !== BCEID_BUSINESS_IDP) {
    throw new AgencyLoginError(
      'invalid_identity',
      'Identity provider is not Business BCeID',
    );
  }

  const userGuid = rawString(c, 'bceid_user_guid');
  if (!userGuid || !GUID_PATTERN.test(userGuid)) {
    throw new AgencyLoginError(
      'invalid_identity',
      'Missing or malformed bceid_user_guid',
    );
  }
  const businessGuid = rawString(c, 'bceid_business_guid');
  if (!businessGuid || !GUID_PATTERN.test(businessGuid)) {
    throw new AgencyLoginError(
      'invalid_identity',
      'Missing or malformed bceid_business_guid',
    );
  }

  return {
    userGuid: userGuid.toUpperCase(),
    businessGuid: businessGuid.toUpperCase(),
    businessName: displayString(c, 'bceid_business_name'),
    username: displayString(c, 'bceid_username'),
    displayName: displayString(c, 'display_name'),
    email: displayString(c, 'email'),
  };
}
