// Une réponse partie avant la fin du corps de la requête (refus 401, 404, 429, 503…) ferme la
// connexion. Sans cela, Node continue de lire le corps annoncé pour garder la connexion, aussi
// lentement que le client le veut, hors du sémaphore des transferts (D-51).
import type { AnyFastifyInstance } from './problem.ts';

export function closeUnreadRequests(app: AnyFastifyInstance): void {
  app.addHook('onSend', async (request, reply, payload) => {
    // `complete` n'existe que sur une vraie requête Node (absent avec inject).
    if ('complete' in request.raw && !request.raw.complete) reply.header('connection', 'close');
    return payload;
  });
}
