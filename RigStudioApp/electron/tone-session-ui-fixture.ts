/** Private fixture transport for an artifacts-only Electron verification profile. Never uses network. */
export function toneSessionSmokeTransport(): typeof fetch {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== 'https://www.tone3000.com/api/v1/user' || (init?.method ?? 'GET') !== 'GET') {
      throw new Error('Vérification isolée : accès réseau TONE3000 désactivé.');
    }
    const authorization = new Headers(init?.headers).get('Authorization');
    if (authorization !== 'Bearer oauth-ui-only-not-a-real-token') {
      return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
    }
    return new Response(JSON.stringify({ id: 424242, username: 'rigstudio-ui-test', display_name: 'RigStudio QA' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
}
