/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" fuerza el modo de vista previa de AI Studio (para probarlo fuera de AI Studio). */
  readonly VITE_ARCA_PREVIEW?: string;
  /** Servidor publicado que consulta la vista previa de AI Studio. */
  readonly VITE_ARCA_SERVER?: string;
}
