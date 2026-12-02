export const guestOperationHeader = 'Allow-Guest';
export const guestOperationProviders = ['r2', '123pan'] as const;
export type GuestOperationProvider = typeof guestOperationProviders[number];

export interface GuestOperationsSettings {
  enabled: boolean;
}
