/**
 * Qué pasa con las peticiones cuando termina la sesión con la app abierta. En vez de fallar esperan a que la persona
 * vuelva a entrar y se repiten: un 401 significa que el servidor no hizo nada, así que repetirlas no duplica nada.
 *
 * Es lógica pura: api.ts la usa en cada petición, AuthGate.tsx le dice quién entró y scripts/ui_logic.test.mjs la prueba.
 */
export interface Session {
  /** La sesión terminó y nadie ha vuelto a entrar. */
  readonly expired: boolean;
  /** Alguien entró, por primera vez o de nuevo. */
  open: (account: string) => void;
  /** Se cerró a propósito. */
  close: () => void;
  /**
   * Envía una petición. Lo que cambia algo (`changes`) no se repite si quien vuelve a entrar es otra cuenta: quedaría a
   * su nombre algo que no hizo.
   */
  send: <R extends { status: number }>(request: () => Promise<R>, changes?: boolean) => Promise<R>;
}

/** `announce` avisa que el servidor respondió 401: una sola vez aunque fallen varias peticiones juntas. */
export function createSession(announce: () => void): Session {
  /** Quien está dentro. Es un objeto nuevo cada vez que alguien entra: así se distingue una respuesta atrasada. */
  let current: { account: string } | null = null;
  let ended: { wait: Promise<void>; resume: () => void } | null = null;

  const change = (next: typeof current) => {
    current = next;
    ended?.resume();
    ended = null;
  };

  return {
    get expired() {
      return ended !== null;
    },
    open: (account) => change({ account }),
    close: () => change(null),
    async send(request, changes = false) {
      const owner = current?.account;
      for (;;) {
        await ended?.wait;
        if (changes && current?.account !== owner) {
          throw new Error('Entraste con otra cuenta, así que esto no se envió. Vuelve a intentarlo.');
        }
        const sentBy = current;
        const res = await request();
        if (res.status !== 401) return res;
        if (!current) {
          announce(); // sin sesión de Google (contraseña, uso local o vista previa) no hay a quién esperar
          return res;
        }
        if (current === sentBy && !ended) {
          let resume = () => {};
          ended = { wait: new Promise<void>((resolve) => (resume = resolve)), resume: () => resume() };
          announce();
        }
      }
    },
  };
}
