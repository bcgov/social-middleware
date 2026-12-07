export interface CydbUserInfo {
  sub: string;
  email: string;
  name: string;
}

export interface CydbSessionPayload {
  sub: string;
  email: string;
  name: string;
  // ICM contact row ID; undefined when no ICM contact matched the BCSC ID
  contactId?: string;
  jti: string;
  iat?: number;
  exp?: number;
}
