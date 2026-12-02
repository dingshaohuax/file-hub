export interface StorageProviderInfo {
  id: string;
  name: string;
  available: boolean;
  maxUploadBytes?: number;
  publicBaseUrl?: string;
  privateContent?: boolean;
  rootName?: string;
}

export interface StoredFile {
  id: string;
  name: string;
  size: number;
  uploadedAt: string;
}

export interface StorageFolder {
  id: string;
  name: string;
}

export interface FilePage {
  files: StoredFile[];
  folders?: StorageFolder[];
  cursor?: string;
}

export interface StorageProvidersResponse {
  providers: StorageProviderInfo[];
}

export interface UploadResponse {
  file: StoredFile;
}

export interface CreateFolderResponse {
  folder: StorageFolder;
}

export interface ApiError {
  error: { code: string; message: string };
}
