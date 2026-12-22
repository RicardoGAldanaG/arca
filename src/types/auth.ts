/** Modo de acceso del servidor: Google + lista de acceso, contraseña única o uso local abierto. */
export type AuthMode = 'google' | 'password' | 'open';

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
}

export interface AuthConfig {
  mode: AuthMode;
  firebase: FirebaseWebConfig | null;
}

export type UserRole = 'admin' | 'user';

export interface AuthUser {
  email: string;
  name: string;
  picture: string;
  role: UserRole;
  via: AuthMode;
  /** Vista previa de AI Studio: puede consultar todo, pero no guardar ni borrar. */
  readOnly?: boolean;
}

/** Cuenta en la lista de acceso. managedByServer: administradora definida en el servidor. */
export interface AccessEntry {
  email: string;
  role: UserRole;
  name: string;
  picture: string;
  lastLogin?: string | null;
  addedBy?: string;
  managedByServer: boolean;
}
