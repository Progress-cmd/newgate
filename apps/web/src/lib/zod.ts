// Seule entrée de zod dans l'interface. Il compile ses schémas avec `eval` s'il le peut, et l'essaie dès le premier
// schéma : la CSP l'interdit et chaque essai serait signalé. À régler avant tout schéma, donc ici.
import { z } from 'zod';

z.config({ jitless: true });

export { z };
