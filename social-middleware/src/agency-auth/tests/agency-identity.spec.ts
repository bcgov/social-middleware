import { AgencyLoginError, parseAgencyClaims } from '../agency-identity';

const USER_GUID = '0bf4843f9bf2423abb2a5aa88b725d89';
const BUSINESS_GUID = 'A1B2C3D4E5F60718293A4B5C6D7E8F90';

const validClaims = (overrides: Record<string, unknown> = {}) => ({
  preferred_username: `${USER_GUID}@bceidbusiness`,
  identity_provider: 'bceidbusiness',
  bceid_user_guid: USER_GUID,
  bceid_business_guid: BUSINESS_GUID,
  bceid_business_name: ' Acme Agency ',
  bceid_username: 'jsmith',
  display_name: 'Smith, Jane',
  email: 'jane@example.com',
  ...overrides,
});

const expectRejected = (claims: unknown) => {
  try {
    parseAgencyClaims(claims);
    throw new Error('expected rejection');
  } catch (err) {
    expect(err).toBeInstanceOf(AgencyLoginError);
    expect((err as AgencyLoginError).code).toBe('invalid_identity');
  }
};

describe('parseAgencyClaims', () => {
  it('returns the identity with GUIDs upper-cased', () => {
    expect(parseAgencyClaims(validClaims())).toEqual({
      userGuid: USER_GUID.toUpperCase(),
      businessGuid: BUSINESS_GUID,
      businessName: 'Acme Agency',
      username: 'jsmith',
      displayName: 'Smith, Jane',
      email: 'jane@example.com',
    });
  });

  it('accepts claims without identity_provider', () => {
    expect(() =>
      parseAgencyClaims(validClaims({ identity_provider: undefined })),
    ).not.toThrow();
  });

  it.each([null, undefined, 'x', 42, []])(
    'rejects non-object claims (%p)',
    (c) => {
      expectRejected(c);
    },
  );
  it.each([
    ['BCSC subject', { preferred_username: 'abc@bcsc' }],
    ['IDIR', { preferred_username: `${USER_GUID}@idir` }],
    ['basic BCeID', { preferred_username: `${USER_GUID}@bceidbasic` }],
    ['missing preferred_username', { preferred_username: undefined }],
    ['wrong identity_provider', { identity_provider: 'idir' }],
  ])('rejects a non-Business-BCeID identity: %s', (_label, overrides) => {
    expectRejected(validClaims(overrides));
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['31 chars', USER_GUID.slice(1)],
    ['33 chars', `${USER_GUID}0`],
    ['hyphenated', '0bf4843f-9bf2-423a-bb2a-5aa88b725d89'],
    ['padded', ` ${USER_GUID.slice(1)}`],
    ['injection', "0bf4843f9bf2423abb2a5aa88b72' OR"],
    ['not a string', 12345],
  ])('rejects bad bceid_user_guid: %s', (_label, value) => {
    expectRejected(validClaims({ bceid_user_guid: value }));
  });

  it.each([
    ['missing', undefined],
    ['31 chars', BUSINESS_GUID.slice(1)],
    ['non-alphanumeric', `${BUSINESS_GUID.slice(1)}-`],
  ])('rejects bad bceid_business_guid: %s', (_label, value) => {
    expectRejected(validClaims({ bceid_business_guid: value }));
  });
});
