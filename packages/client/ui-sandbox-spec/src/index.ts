/**
 * Sandbox-boundary surfaces plugin, node half. The empty apply exists so the
 * plugin appears in the host composition / Loader; the browser half ships the
 * composer control through exports["./client"], discovered from the
 * package.json `dsh.client` declaration.
 */

/** Host plugin body — no host-side behavior for this surface plugin. */
export function apply(): void {}
