export interface LoginResponse {
  token: string;
  expiresAt: number;
}

export interface SessionResponse {
  authenticated: true;
  expiresAt: number;
}
